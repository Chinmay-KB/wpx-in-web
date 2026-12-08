// wpx-in-web: a minimal Hyper-V "host" for v86, written in page JavaScript.
//
// Windows Phone 8.1's emulator image only takes touch input through Hyper-V devices:
//   ACPI\VMBus -> vmbus.sys -> VMBus channel {CFA8B69E-...} -> VMBusHID.sys -> HID mouse/touch -> mouclasswp
// This file provides just enough of Hyper-V for that path:
//   - CPUID leaves (in the patched v86 wasm, enabled through set_hyperv), hypercall page, SynIC MSRs,
//   - HvPostMessage / HvSignalEvent hypercalls,
//   - the VMBus control protocol (version, offers, GPADLs, open channel) and ring buffers,
//   - one synthetic HID device (the Hyper-V absolute mouse), fed from browser pointer events,
//   - an ACPI SSDT with the VMBus device, patched into the BIOS tables before Windows boots.
// Requires the patched v86 build (exports set_hyperv/apic_inject, imports hv_rdmsr/hv_wrmsr/hv_hypercall).
"use strict";

(function () {

const HV_MSR_GUEST_OS_ID = 0x40000000, HV_MSR_HYPERCALL = 0x40000001, HV_MSR_VP_INDEX = 0x40000002;
const HV_MSR_TIME_REF_COUNT = 0x40000020;
const HV_MSR_SCONTROL = 0x40000080, HV_MSR_SVERSION = 0x40000081, HV_MSR_SIEFP = 0x40000082;
const HV_MSR_SIMP = 0x40000083, HV_MSR_EOM = 0x40000084, HV_MSR_SINT0 = 0x40000090;

const HVCALL_POST_MESSAGE = 0x5c, HVCALL_SIGNAL_EVENT = 0x5d;
const HV_STATUS_SUCCESS = 0, HV_STATUS_INVALID_HYPERCALL_CODE = 2, HV_STATUS_INVALID_CONNECTION_ID = 0x12;

const VMBUS_MESSAGE_SINT = 2, VMBUS_MESSAGE_CONNECTION_ID = 1;

// VMBus channel message types
const CH = { OFFER: 1, RESCIND: 2, REQUESTOFFERS: 3, ALLOFFERS_DELIVERED: 4, OPENCHANNEL: 5, OPENCHANNEL_RESULT: 6,
  CLOSECHANNEL: 7, GPADL_HEADER: 8, GPADL_BODY: 9, GPADL_CREATED: 10, GPADL_TEARDOWN: 11, GPADL_TORNDOWN: 12,
  RELID_RELEASED: 13, INITIATE_CONTACT: 14, VERSION_RESPONSE: 15, UNLOAD: 16, UNLOAD_RESPONSE: 17 };
const CH_NAME = Object.fromEntries(Object.entries(CH).map(([k, v]) => [v, k]));

const VM_PKT_DATA_INBAND = 6, VM_PKT_COMP = 11;

// CPUID 0x40000003 privileges: AccessSynicRegs | AccessHypercallMsrs | AccessVpIndex ; PostMessages | SignalEvents
// CPUID 0x40000003 EAX: AccessVpRunTimeReg(0) AccessPartitionReferenceCounter(1) AccessSynicRegs(2)
// AccessIntrCtrlRegs(4, APIC MSRs) AccessHypercallMsrs(5) AccessVpIndex(6); EBX: PostMessages(4) SignalEvents(5)
// Bit 3 (AccessSyntheticTimerRegs) is NOT advertised: with it the HAL drives its clock tick from a synthetic
// timer, which a browser main loop cannot deliver reliably. winhv.sys insists on bit 3, so its check is
// hot-patched instead (see GUEST_PATCHES).
const HV_FEATURES = [0x77, (1 << 4) | (1 << 5), 0, 0];

// In-memory patches to the image's Hyper-V drivers, applied while they load (identified by PE TimeDateStamp).
// x86 Windows has no PatchGuard, and the files on disk stay untouched (so code integrity is not affected).
const GUEST_PATCHES = [
  // vmbus.sys: its resource filter swaps the ACPI line IRQ for per-CPU message interrupts, which this platform
  // cannot grant. "xor esi,esi; inc esi" -> "xor esi,esi; nop" keeps the line IRQ.
  { name: "vmbus.sys", stamp: 0x5346598d, rva: 0xa000, from: [0xf6, 0x46], to: [0xf6, 0x90] },
  // winhv.sys: feature check requires AccessSyntheticTimerRegs; drop that one test ("je fail" -> nops).
  { name: "winhv.sys", stamp: 0x53465a34, rva: 0x174a, from: [0x74, 0x1c], to: [0x90, 0x90] },
];
const HV_MSR_STIMER0_CONFIG = 0x400000B0;   // config/count pairs for timers 0..3
const HVMSG_TIMER_EXPIRED = 0x80000010;
const HV_MSR_VP_RUNTIME = 0x40000010, HV_MSR_EOI = 0x40000070, HV_MSR_ICR = 0x40000071, HV_MSR_TPR = 0x40000072;
const HV_MSR_VP_ASSIST = 0x40000073;
const DEBUG_PORT = 0x5F0;   // the SSDT's _STA writes here, so we can see Windows evaluating the VMBus device

function guidBytes(s) {
  const h = s.replace(/[{}-]/g, "");
  const b = [];
  const le = (hex) => { for (let i = hex.length - 2; i >= 0; i -= 2) b.push(parseInt(hex.substr(i, 2), 16)); };
  le(h.substr(0, 8)); le(h.substr(8, 4)); le(h.substr(12, 4));
  for (let i = 16; i < 32; i += 2) b.push(parseInt(h.substr(i, 2), 16));
  return b;
}

// Hyper-V synthetic mouse report descriptor: 5 buttons, absolute X/Y 0..0x7FFF, wheel. Report: 6 bytes, no ID.
const MOUSE_REPORT_DESC = [
  0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x05, 0x15, 0x00, 0x25, 0x01, 0x95, 0x05, 0x75, 0x01, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x03, 0x81, 0x01,
  0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x00, 0x26, 0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02,
  0x05, 0x01, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06,
  0xC0, 0xC0,
];

class HyperV {
  constructor(emulator, opts = {}) {
    this.emulator = emulator;
    this.opts = opts;
    this.log = opts.log || ((s) => console.log("[hv] " + s));
    this.verbose = !!opts.verbose;
    this.reset();
    this.devices = [];
  }

  get cpu() { return this.emulator.v86.cpu; }
  get mem() { return this.cpu.mem8; }

  reset() {
    // SCONTROL resets to enabled (as in KVM); Windows never writes it but relies on SynIC interrupts.
    this.msr = { guest_os_id: [0, 0], hypercall: [0, 0], scontrol: 1, siefp: 0, simp: 0, sint: new Array(16).fill(0x10000),
      vp_assist: [0, 0] };
    this.ref_offset = 0;        // keeps the 100 ns reference counter monotonic across snapshot restores
    this.rd_high = 0;
    this.version = 0;
    this.interrupt_page = 0;
    this.msg_queues = new Map(); // sint -> pending host->guest messages [{type, bytes}]
    this.stimers = [0, 1, 2, 3].map(() => ({ config: 0, count: 0, deadline: null }));
    this.gpadls = new Map();    // handle -> { relid, pfns: [], expected, ranges }
    this.connected = false;
    this.stats = { hypercalls: 0, posts: 0, signals: 0, msgs_out: 0, irqs: 0 };
  }

  // ---------------- plumbing ----------------
  install() {
    const cpu = this.cpu;
    cpu.hv_handler = this;
    const ex = cpu.wm.exports;
    if (!ex.set_hyperv || !ex.apic_inject) throw new Error("v86 build lacks Hyper-V hooks");
    ex.set_hyperv(1, HV_FEATURES[0], HV_FEATURES[1], HV_FEATURES[2], HV_FEATURES[3], 0);
    this.log("installed: Hyper-V CPUID leaves enabled");
    this.install_debug_port();
    // Synthetic timers are checked from v86's hardware timer loop, which also decides how long HLT may sleep.
    if (!cpu.__hv_timers) {
      cpu.__hv_timers = true;
      const orig = cpu.run_hardware_timers.bind(cpu);
      cpu.run_hardware_timers = (a, t) => Math.min(orig(a, t), this.check_timers());
    }
  }

  install_debug_port() {
    if (this._dbg_port) return;
    this._dbg_port = true;
    this.cpu.io.register_write(DEBUG_PORT, this, (v) => this.log("ACPI probe: Windows evaluated VMBS._STA (" + v + ")"));
  }

  u32(pa) { const m = this.mem; return (m[pa] | m[pa + 1] << 8 | m[pa + 2] << 16 | m[pa + 3] << 24) >>> 0; }
  u16(pa) { const m = this.mem; return m[pa] | m[pa + 1] << 8; }
  u64(pa) { return this.u32(pa) + this.u32(pa + 4) * 4294967296; }
  w32(pa, v) { const m = this.mem; m[pa] = v; m[pa + 1] = v >>> 8; m[pa + 2] = v >>> 16; m[pa + 3] = v >>> 24; }
  w16(pa, v) { const m = this.mem; m[pa] = v; m[pa + 1] = v >>> 8; }
  w64(pa, v) { this.w32(pa, v % 4294967296); this.w32(pa + 4, Math.floor(v / 4294967296)); }

  inject(sint) {
    const v = this.msr.sint[sint];
    if (!(this.msr.scontrol & 1) || (v & 0x10000)) {
      if (this.verbose) this.log(`SINT${sint} masked/disabled, not injecting`);
      return false;
    }
    this.stats.irqs++;
    this.cpu.wm.exports.apic_inject(v & 0xFF, (v >> 17) & 1);
    return true;
  }

  // ---------------- MSRs ----------------
  rdmsr(i) {
    let lo = 0, hi = 0;
    const m = this.msr;
    switch (i) {
      case HV_MSR_GUEST_OS_ID: [lo, hi] = m.guest_os_id; break;
      case HV_MSR_HYPERCALL: [lo, hi] = m.hypercall; break;
      case HV_MSR_VP_INDEX: lo = 0; break;
      case HV_MSR_SCONTROL: lo = m.scontrol; break;
      case HV_MSR_SVERSION: lo = 1; break;
      case HV_MSR_SIEFP: lo = m.siefp; break;
      case HV_MSR_SIMP: lo = m.simp; break;
      case HV_MSR_EOM: lo = 0; break;
      case HV_MSR_TIME_REF_COUNT: case HV_MSR_VP_RUNTIME: {
        const t = this.ref_time(); lo = t % 4294967296; hi = Math.floor(t / 4294967296); break;
      }
      case HV_MSR_TPR: lo = this.cpu.wm.exports.apic_mmio_read(0x80); break;
      case HV_MSR_VP_ASSIST: [lo, hi] = m.vp_assist; break;
      case HV_MSR_ICR: lo = this.cpu.wm.exports.apic_mmio_read(0x300); hi = this.cpu.wm.exports.apic_mmio_read(0x310); break;
      default:
        if (i >= HV_MSR_STIMER0_CONFIG && i < HV_MSR_STIMER0_CONFIG + 8) {
          const t = this.stimers[(i - HV_MSR_STIMER0_CONFIG) >> 1];
          const v = (i - HV_MSR_STIMER0_CONFIG) & 1 ? t.count : t.config;
          lo = v % 4294967296; hi = Math.floor(v / 4294967296); break;
        }
        if (i >= HV_MSR_SINT0 && i < HV_MSR_SINT0 + 16) lo = m.sint[i - HV_MSR_SINT0];
        else this.log("rdmsr unknown " + i.toString(16));
    }
    if (this.verbose && i !== HV_MSR_TIME_REF_COUNT) this.log(`rdmsr ${i.toString(16)} -> ${hi.toString(16)}:${(lo >>> 0).toString(16)}`);
    this.rd_high = hi;
    return lo | 0;
  }
  rdmsr_high() { return this.rd_high | 0; }

  now_ms() { return this.emulator.microtick ? this.emulator.microtick() : performance.now(); }   // guest clock (may be time-scaled)

  ref_time() {   // 100 ns units, monotonic
    const t = Math.floor(this.now_ms() * 10000) + this.ref_offset;
    if (this.last_ref !== undefined && t < this.last_ref) { this.ref_offset += this.last_ref - t; return this.last_ref; }
    this.last_ref = t;
    return t;
  }

  wrmsr(i, lo, hi) {
    const m = this.msr;
    if ((i !== HV_MSR_EOM && i !== HV_MSR_EOI && i !== HV_MSR_TPR) || this.verbose) this.log(`wrmsr ${i.toString(16)} = ${hi.toString(16)}:${lo.toString(16)}`);
    switch (i) {
      case HV_MSR_GUEST_OS_ID: m.guest_os_id = [lo, hi]; break;
      case HV_MSR_HYPERCALL: {
        m.hypercall = [lo, hi];
        if (lo & 1) {
          const gpa = lo & ~0xFFF;
          // vmcall; ret  (the patched v86 turns vmcall into a hypercall callback)
          [0x0F, 0x01, 0xC1, 0xC3].forEach((b, k) => { this.mem[gpa + k] = b; });
          try { this.cpu.wm.exports.jit_dirty_cache(gpa, gpa + 4096); } catch (e) { /* optional */ }
          this.log("hypercall page at " + gpa.toString(16));
        }
        break;
      }
      case HV_MSR_SCONTROL: m.scontrol = lo; break;
      case HV_MSR_SIEFP: m.siefp = lo; break;
      case HV_MSR_SIMP: m.simp = lo; break;
      case HV_MSR_EOM: this.deliver_queued(); break;
      case HV_MSR_EOI: this.cpu.wm.exports.apic_mmio_write(0xB0, 0); break;
      case HV_MSR_TPR: this.cpu.wm.exports.apic_mmio_write(0x80, lo); break;
      case HV_MSR_ICR: this.cpu.wm.exports.apic_mmio_write(0x310, hi); this.cpu.wm.exports.apic_mmio_write(0x300, lo); break;
      case HV_MSR_VP_ASSIST: m.vp_assist = [lo, hi]; break;
      default:
        if (i >= HV_MSR_STIMER0_CONFIG && i < HV_MSR_STIMER0_CONFIG + 8) {
          this.write_stimer((i - HV_MSR_STIMER0_CONFIG) >> 1, (i - HV_MSR_STIMER0_CONFIG) & 1, lo + hi * 4294967296);
          break;
        }
        if (i >= HV_MSR_SINT0 && i < HV_MSR_SINT0 + 16) m.sint[i - HV_MSR_SINT0] = lo;
        else this.log("wrmsr unknown " + i.toString(16));
    }
  }

  // ---------------- hypercalls ----------------
  hypercall() {
    const r = this.cpu.reg32;      // eax ecx edx ebx esp ebp esi edi
    const ctl_lo = r[0] >>> 0, ctl_hi = r[2] >>> 0;
    const code = ctl_lo & 0xFFFF, fast = !!(ctl_lo & 0x10000);
    const in_gpa = r[1] >>> 0;     // ECX (low), EBX high (ignored: < 4 GB)
    this.stats.hypercalls++;
    let status = HV_STATUS_SUCCESS;
    if (code === HVCALL_POST_MESSAGE) {
      this.stats.posts++;
      const conn = this.u32(in_gpa), type = this.u32(in_gpa + 8), size = this.u32(in_gpa + 12);
      const payload = this.mem.slice(in_gpa + 16, in_gpa + 16 + Math.min(size, 240));
      if (conn !== VMBUS_MESSAGE_CONNECTION_ID && conn !== 4) {
        this.log(`post_message to unknown connection ${conn}`);
        status = HV_STATUS_INVALID_CONNECTION_ID;
      } else {
        // Handle after the hypercall returns (outside the instruction).
        setTimeout(() => this.on_channel_message(payload, type), 0);
      }
    } else if (code === HVCALL_SIGNAL_EVENT) {
      this.stats.signals++;
      const conn = fast ? in_gpa : this.u32(in_gpa);
      setTimeout(() => this.on_signal(conn), 0);
    } else {
      this.log(`unknown hypercall ${code.toString(16)} ctl=${ctl_hi.toString(16)}:${ctl_lo.toString(16)} fast=${fast}`);
      status = HV_STATUS_INVALID_HYPERCALL_CODE;
    }
    r[0] = status;
    r[2] = 0;
  }

  // ---------------- SynIC message delivery ----------------
  post_to_guest(bytes) { this.post(VMBUS_MESSAGE_SINT, 1, bytes); }

  post(sint, type, bytes) {
    if (!this.msg_queues.has(sint)) this.msg_queues.set(sint, []);
    this.msg_queues.get(sint).push({ type, bytes });
    this.deliver_sint(sint);
  }

  deliver_queued() { for (const sint of this.msg_queues.keys()) this.deliver_sint(sint); }

  deliver_sint(sint) {
    const q = this.msg_queues.get(sint);
    if (!q || !q.length) return;
    if (!(this.msr.simp & 1)) { if (this.verbose) this.log("SIMP not enabled; message queued"); return; }
    const slot = (this.msr.simp & ~0xFFF) + sint * 256;
    if (this.u32(slot) !== 0) {
      this.mem[slot + 5] |= 1; // message pending: guest writes EOM when the slot is free
      return;
    }
    const { type, bytes } = q.shift();
    const m = this.mem;
    for (let k = 0; k < 256; k++) m[slot + k] = 0;
    this.w32(slot, type);
    m[slot + 4] = bytes.length;           // payload size
    m[slot + 5] = q.length ? 1 : 0;
    m.set(bytes, slot + 16);
    this.stats.msgs_out++;
    if (this.verbose && type === 1) this.log(`-> guest ${CH_NAME[bytes[0]] || bytes[0]} (${bytes.length} bytes)`);
    this.inject(sint);
  }

  // ---------------- synthetic timers ----------------
  // config: bit0 enable, bit1 periodic, bit2 lazy, bit3 auto-enable, bits 16-19 SINT. count: period (periodic)
  // or absolute expiry (one-shot), both in 100 ns reference-counter units.
  write_stimer(k, is_count, v) {
    const t = this.stimers[k];
    if (is_count) {
      t.count = v;
      if (v === 0 && !(t.config & 2)) t.config &= ~1;
      else if (t.config & 8) t.config |= 1;   // auto-enable
    } else {
      t.config = v;
    }
    this.arm_stimer(k);
    if (this.verbose) this.log(`stimer${k} config ${t.config.toString(16)} count ${t.count} deadline ${t.deadline}`);
  }
  arm_stimer(k) {
    const t = this.stimers[k];
    if (!(t.config & 1) || t.count === 0) { t.deadline = null; return; }
    t.deadline = t.config & 2 ? this.ref_time() + t.count : t.count;
  }
  check_timers() {   // returns ms until the next deadline (for v86's idle sleep)
    let next = 100;
    const now = this.ref_time();
    for (let k = 0; k < 4; k++) {
      const t = this.stimers[k];
      if (t.deadline === null) continue;
      if (now >= t.deadline) {
        const sint = (t.config >> 16) & 15;
        const p = new Uint8Array(24), dv = new DataView(p.buffer);
        dv.setUint32(0, k, true);
        dv.setUint32(8, t.deadline % 4294967296, true); dv.setUint32(12, Math.floor(t.deadline / 4294967296), true);
        dv.setUint32(16, now % 4294967296, true); dv.setUint32(20, Math.floor(now / 4294967296), true);
        if (t.config & 2) {
          t.deadline += t.count;
          if (t.deadline <= now) t.deadline = now + t.count;
        } else {
          t.deadline = null;
          t.config &= ~1;
        }
        this.post(sint, HVMSG_TIMER_EXPIRED, p);
      }
      if (t.deadline !== null) next = Math.min(next, Math.max(0, (t.deadline - now) / 10000));
    }
    return next;
  }

  signal_channel(relid) {
    if (this.version >= ((2 << 16) | 4)) {          // Win8+: per-channel bit in the SINT2 event flags page
      if (!(this.msr.siefp & 1)) return;
      const base = (this.msr.siefp & ~0xFFF) + VMBUS_MESSAGE_SINT * 256;
      this.mem[base + (relid >> 3)] |= 1 << (relid & 7);
    } else {                                         // older: bit in the receive half of the interrupt page
      if (this.interrupt_page) this.mem[this.interrupt_page + (relid >> 3)] |= 1 << (relid & 7);
      if (this.msr.siefp & 1) this.mem[(this.msr.siefp & ~0xFFF) + VMBUS_MESSAGE_SINT * 256] |= 1;
    }
    this.inject(VMBUS_MESSAGE_SINT);
  }

  // ---------------- VMBus control protocol ----------------
  on_channel_message(p, type) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    const msgtype = dv.getUint32(0, true);
    this.log(`<- guest ${CH_NAME[msgtype] || msgtype} (${p.length} bytes)`);
    switch (msgtype) {
      case CH.INITIATE_CONTACT: {
        const ver = dv.getUint32(8, true);
        const ok = ver <= ((3 << 16) | 0);   // up to Windows 8.1 protocol
        if (ok) {
          this.version = ver;
          this.interrupt_page = dv.getUint32(16, true);
          this.connected = true;
        }
        this.log(`initiate_contact version ${ver >>> 16}.${ver & 0xFFFF} -> ${ok ? "accepted" : "rejected"}`);
        const r = new Uint8Array(16), rv = new DataView(r.buffer);
        rv.setUint32(0, CH.VERSION_RESPONSE, true);
        r[8] = ok ? 1 : 0;   // version_supported
        r[9] = 0;            // connection_state
        rv.setUint32(12, VMBUS_MESSAGE_CONNECTION_ID, true);
        this.post_to_guest(r);
        break;
      }
      case CH.REQUESTOFFERS:
        for (const d of this.devices) this.post_to_guest(this.offer_msg(d));
        { const r = new Uint8Array(8); r[0] = CH.ALLOFFERS_DELIVERED; this.post_to_guest(r); }
        break;
      case CH.GPADL_HEADER: {
        const relid = dv.getUint32(8, true), handle = dv.getUint32(12, true);
        const range_buflen = dv.getUint16(16, true), rangecount = dv.getUint16(18, true);
        const byte_count = dv.getUint32(20, true), byte_offset = dv.getUint32(24, true);
        const npfn = Math.ceil((byte_offset + byte_count) / 4096);
        const pfns = [];
        for (let o = 28; o + 8 <= p.length && pfns.length < npfn; o += 8) pfns.push(dv.getUint32(o, true));
        this.gpadls.set(handle, { relid, pfns, npfn, byte_count, byte_offset });
        this.log(`gpadl ${handle} relid ${relid}: ${byte_count} bytes, ${npfn} pages, ${pfns.length} in header, ranges ${rangecount}/${range_buflen}`);
        if (pfns.length >= npfn) this.gpadl_created(handle);
        break;
      }
      case CH.GPADL_BODY: {
        const handle = dv.getUint32(12, true);
        const g = this.gpadls.get(handle);
        if (!g) { this.log("gpadl body for unknown handle " + handle); break; }
        for (let o = 16; o + 8 <= p.length && g.pfns.length < g.npfn; o += 8) g.pfns.push(dv.getUint32(o, true));
        if (g.pfns.length >= g.npfn) this.gpadl_created(handle);
        break;
      }
      case CH.OPENCHANNEL: {
        const relid = dv.getUint32(8, true), openid = dv.getUint32(12, true), gh = dv.getUint32(16, true);
        const send_pages = dv.getUint32(24, true);
        const d = this.devices.find((x) => x.relid === relid);
        const g = this.gpadls.get(gh);
        let status = 0;
        if (!d || !g) { status = 1; this.log(`open: bad relid ${relid} or gpadl ${gh}`); }
        else {
          d.open(this, g.pfns.slice(0, send_pages), g.pfns.slice(send_pages));
          this.log(`open relid ${relid}: send ring ${send_pages} pages, recv ring ${g.pfns.length - send_pages} pages`);
        }
        const r = new Uint8Array(20), rv = new DataView(r.buffer);
        rv.setUint32(0, CH.OPENCHANNEL_RESULT, true);
        rv.setUint32(8, relid, true); rv.setUint32(12, openid, true); rv.setUint32(16, status, true);
        this.post_to_guest(r);
        if (d && !status) setTimeout(() => d.on_opened(this), 0);
        break;
      }
      case CH.CLOSECHANNEL: {
        const relid = dv.getUint32(8, true);
        const d = this.devices.find((x) => x.relid === relid);
        if (d) d.close();
        break;
      }
      case CH.GPADL_TEARDOWN: {
        const relid = dv.getUint32(8, true), handle = dv.getUint32(12, true);
        this.gpadls.delete(handle);
        const r = new Uint8Array(12), rv = new DataView(r.buffer);
        rv.setUint32(0, CH.GPADL_TORNDOWN, true); rv.setUint32(8, handle, true);
        void relid;
        this.post_to_guest(r);
        break;
      }
      case CH.UNLOAD: {
        const r = new Uint8Array(8); r[0] = CH.UNLOAD_RESPONSE; this.post_to_guest(r);
        break;
      }
      case CH.RELID_RELEASED:
        break;
      default:
        this.log("unhandled channel message " + msgtype);
    }
  }

  gpadl_created(handle) {
    const g = this.gpadls.get(handle);
    const r = new Uint8Array(20), rv = new DataView(r.buffer);
    rv.setUint32(0, CH.GPADL_CREATED, true);
    rv.setUint32(8, g.relid, true); rv.setUint32(12, handle, true); rv.setUint32(16, 0, true);
    this.post_to_guest(r);
  }

  offer_msg(d) {
    // vmbus_channel_offer_channel: header(8) + offer(176) + child_relid, monitorid, flags, connection_id
    const r = new Uint8Array(8 + 176 + 12), rv = new DataView(r.buffer);
    rv.setUint32(0, CH.OFFER, true);
    r.set(guidBytes(d.type_guid), 8);
    r.set(guidBytes(d.instance_guid), 24);
    rv.setUint16(56, d.chn_flags || 0, true);       // chn_flags
    rv.setUint16(58, 0, true);                      // mmio_megabytes
    if (d.pipe_mode !== undefined) rv.setUint32(60, d.pipe_mode, true);
    rv.setUint16(180, 0, true);                     // sub_channel_index
    rv.setUint32(184, d.relid, true);               // child_relid
    r[188] = 0;                                     // monitorid
    r[189] = 0;                                     // monitor_allocated = 0: guest signals with HvSignalEvent
    rv.setUint16(190, 1, true);                     // is_dedicated_interrupt (as QEMU)
    rv.setUint32(192, d.connection_id, true);       // connection_id
    return r;
  }

  on_signal(conn) {
    if (this.verbose) this.log("signal_event conn " + conn);
    for (const d of this.devices) if (d.is_open) d.poll(this);
  }

  // ---------------- guest driver hot-patching (cold boot only) ----------------
  // Walk the present kernel mappings, find the drivers by PE timestamp and patch every loaded copy.
  patch_drivers() {
    const cpu = this.cpu, m = this.mem;
    if (!(cpu.cr[0] & 0x80000000)) return 0;
    const cr3 = cpu.cr[3] >>> 0, pae = cpu.cr[4] & 32;
    const pages = [];   // [va, pa] of present 4K kernel pages starting with "MZ"
    const visit = (va, pa) => { if (pa + 0x40 <= m.length && m[pa] === 0x4D && m[pa + 1] === 0x5A) pages.push([va, pa]); };
    if (pae) {
      for (let i = 2; i < 4; i++) {
        const e1 = this.u32((cr3 & ~31) + i * 8); if (!(e1 & 1)) continue;
        for (let j = 0; j < 512; j++) {
          const e2 = this.u32((e1 & 0xFFFFF000) + j * 8); if (!(e2 & 1) || (e2 & 0x80)) continue;
          for (let k = 0; k < 512; k++) {
            const e3 = this.u32((e2 & 0xFFFFF000) + k * 8); if (!(e3 & 1)) continue;
            visit(((i << 30) | (j << 21) | (k << 12)) >>> 0, (e3 & 0xFFFFF000) >>> 0);
          }
        }
      }
    }
    else {
      for (let j = 512; j < 1024; j++) {
        const e2 = this.u32((cr3 & 0xFFFFF000) + j * 4); if (!(e2 & 1) || (e2 & 0x80)) continue;
        for (let k = 0; k < 1024; k++) {
          const e3 = this.u32((e2 & 0xFFFFF000) + k * 4); if (!(e3 & 1)) continue;
          visit(((j << 22) | (k << 12)) >>> 0, (e3 & 0xFFFFF000) >>> 0);
        }
      }
    }
    const va2pa = (va) => this.walk(va);
    let applied = 0;
    for (const [va, pa] of pages) {
      const lf = this.u32(pa + 0x3C); if (lf > 0x800) continue;
      if (this.u32(pa + lf) !== 0x4550) continue;
      const stamp = this.u32(pa + lf + 8);
      for (const p of GUEST_PATCHES) {
        if (p.stamp !== stamp) continue;
        const t = va2pa(va + p.rva); if (t < 0) continue;
        const cur = [m[t], m[t + 1]];
        if (cur[0] === p.to[0] && cur[1] === p.to[1]) continue;
        if (cur[0] !== p.from[0] || cur[1] !== p.from[1]) continue;
        m[t] = p.to[0]; m[t + 1] = p.to[1];
        try { this.cpu.wm.exports.jit_dirty_cache(t & ~0xFFF, (t & ~0xFFF) + 4096); } catch (e) { /* optional */ }
        this.log(`patched ${p.name} at ${(va >>> 0).toString(16)}`);
        applied++;
      }
    }
    return applied;
  }

  walk(va) {   // side-effect-free guest page walk; -1 if not present
    va >>>= 0;
    const cr3 = this.cpu.cr[3] >>> 0, pae = this.cpu.cr[4] & 32;
    if (pae) {
      const e1 = this.u32((cr3 & ~31) + (va >>> 30) * 8); if (!(e1 & 1)) return -1;
      const e2 = this.u32((e1 & 0xFFFFF000) + ((va >>> 21) & 511) * 8); if (!(e2 & 1)) return -1;
      if (e2 & 0x80) return ((e2 & 0xFFE00000) | (va & 0x1FFFFF)) >>> 0;
      const e3 = this.u32((e2 & 0xFFFFF000) + ((va >>> 12) & 511) * 8); if (!(e3 & 1)) return -1;
      return ((e3 & 0xFFFFF000) | (va & 0xFFF)) >>> 0;
    }
    const e2 = this.u32((cr3 & 0xFFFFF000) + (va >>> 22) * 4); if (!(e2 & 1)) return -1;
    if (e2 & 0x80) return ((e2 & 0xFFC00000) | (va & 0x3FFFFF)) >>> 0;
    const e3 = this.u32((e2 & 0xFFFFF000) + ((va >>> 12) & 1023) * 4); if (!(e3 & 1)) return -1;
    return ((e3 & 0xFFFFF000) | (va & 0xFFF)) >>> 0;
  }

  // Run patch_drivers every 250 ms until the VMBus handshake happens (or 15 minutes pass).
  start_patching() {
    const t0 = Date.now();
    const tick = () => {
      if (this.connected || Date.now() - t0 > 900000) return;
      try { this.patch_drivers(); } catch (e) { this.log("patch error " + e); }
      setTimeout(tick, 250);
    };
    setTimeout(tick, 250);
  }

  // ---------------- ACPI: add an SSDT with the VMBus device ----------------
  // Call after the BIOS built its tables and before the OS loader reads them (e.g. on the first disk read).
  inject_ssdt(where) {
    const m = this.mem;
    let rsdp = -1;
    for (let a = 0xE0000; a < 0x100000; a += 16) {
      if (m[a] === 0x52 && m[a + 1] === 0x53 && m[a + 2] === 0x44 && m[a + 3] === 0x20 &&
          String.fromCharCode(...m.slice(a, a + 8)) === "RSD PTR ") { rsdp = a; break; }
    }
    if (rsdp < 0) { this.log("ACPI: no RSDP"); return false; }
    const rsdt = this.u32(rsdp + 16);
    const rsdt_len = this.u32(rsdt + 4);
    const entries = [];
    for (let o = 36; o < rsdt_len; o += 4) entries.push(this.u32(rsdt + o));
    const sig = (a) => String.fromCharCode(...m.slice(a, a + 4));
    if (entries.some((e) => sig(e) === "SSDT" && String.fromCharCode(...m.slice(e + 16, e + 24)) === "WPXVMBUS")) {
      this.log("ACPI: SSDT already present"); return true;
    }
    const layout = entries.map((e) => `${sig(e)}@${e.toString(16)}+${this.u32(e + 4)}`).join(" ");
    this.log(`ACPI: RSDP@${rsdp.toString(16)} RSDT@${rsdt.toString(16)}+${rsdt_len} ${layout}`);

    const aml = build_vmbus_ssdt();
    const new_rsdt_len = rsdt_len + 4;
    const FADT_LEN = 244;
    const need = ((aml.length + 15) & ~15) + 256 + new_rsdt_len;
    let base = where;
    if (base === undefined) {
      // Free space just below the lowest table, inside the BIOS's reserved high zone (allocated top-down).
      const low = Math.min(rsdt, ...entries);
      base = (low - need - 64) & ~15;
      for (let a = base; a < low; a++) if (m[a] !== 0) { this.log("ACPI: no free space below tables at " + base.toString(16)); return false; }
    }
    m.set(aml, base);
    // Upgrade SeaBIOS's ACPI 1.0 FADT (116 bytes) to revision 4: Windows only grants message-signaled
    // interrupts (which vmbus.sys asks for) when the FADT says MSI is not disabled.
    const nf = base + ((aml.length + 15) & ~15);
    const old_fadt = entries.find((e) => sig(e) === "FACP");
    if (old_fadt !== undefined && this.u32(old_fadt + 4) < FADT_LEN) {
      const ol = this.u32(old_fadt + 4);
      m.fill(0, nf, nf + FADT_LEN);
      m.copyWithin(nf, old_fadt, old_fadt + ol);
      this.w32(nf + 4, FADT_LEN);
      m[nf + 8] = 4;                                   // revision
      this.w16(nf + 109, 0x0003);                      // IAPC_BOOT_ARCH: legacy devices, 8042; MSI not disabled
      this.w64(nf + 132, this.u32(old_fadt + 36));     // X_FIRMWARE_CTRL
      this.w64(nf + 140, this.u32(old_fadt + 40));     // X_DSDT
      const gas = (off, addr, len) => { if (!addr || !len) return; m[nf + off] = 1; m[nf + off + 1] = len * 8; this.w64(nf + off + 4, addr); };
      gas(148, this.u32(old_fadt + 56), m[old_fadt + 88]);       // X_PM1a_EVT_BLK
      gas(160, this.u32(old_fadt + 60), m[old_fadt + 88]);       // X_PM1b_EVT_BLK
      gas(172, this.u32(old_fadt + 64), m[old_fadt + 89]);       // X_PM1a_CNT_BLK
      gas(184, this.u32(old_fadt + 68), m[old_fadt + 89]);       // X_PM1b_CNT_BLK
      gas(196, this.u32(old_fadt + 72), m[old_fadt + 90]);       // X_PM2_CNT_BLK
      gas(208, this.u32(old_fadt + 76), m[old_fadt + 91]);       // X_PM_TMR_BLK
      gas(220, this.u32(old_fadt + 80), m[old_fadt + 92]);       // X_GPE0_BLK
      gas(232, this.u32(old_fadt + 84), m[old_fadt + 93]);       // X_GPE1_BLK
      fix_checksum(m, nf, FADT_LEN, 9);
      this.log(`ACPI: FADT rev ${m[old_fadt + 8]} (${ol} bytes) upgraded to rev 4 at ${nf.toString(16)}`);
    }
    const nr = nf + 256;
    m.copyWithin(nr, rsdt, rsdt + rsdt_len);
    this.w32(nr + 4, new_rsdt_len);
    this.w32(nr + rsdt_len, base);
    if (old_fadt !== undefined && m[nf + 8] === 4) {
      for (let o = 36; o < rsdt_len; o += 4) if (this.u32(nr + o) === old_fadt) this.w32(nr + o, nf);
    }
    fix_checksum(m, nr, new_rsdt_len, 9);
    this.w32(rsdp + 16, nr);
    fix_checksum(m, rsdp, 20, 8);
    if (m[rsdp + 15] >= 2) fix_checksum(m, rsdp, this.u32(rsdp + 20), 32);
    this.log(`ACPI: SSDT (${aml.length} bytes) at ${base.toString(16)}, new RSDT at ${nr.toString(16)}`);
    return true;
  }

  // ---------------- state (saved next to the v86 snapshot) ----------------
  get_state() {
    return {
      msr: this.msr, ref: this.ref_time(), version: this.version, stimers: this.stimers, interrupt_page: this.interrupt_page, connected: this.connected,
      gpadls: [...this.gpadls.entries()], devices: this.devices.map((d) => d.get_state()),
    };
  }
  set_state(s) {
    this.msr = s.msr; this.version = s.version;
    this.last_ref = undefined; this.ref_offset = s.ref - Math.floor(this.now_ms() * 10000);
    if (s.stimers) { this.stimers = s.stimers; for (let k = 0; k < 4; k++) this.arm_stimer(k); } this.interrupt_page = s.interrupt_page; this.connected = s.connected;
    this.gpadls = new Map(s.gpadls);
    s.devices.forEach((ds, k) => this.devices[k] && this.devices[k].set_state(ds));
  }
}

function fix_checksum(m, at, len, field) {
  m[at + field] = 0;
  let sum = 0;
  for (let k = 0; k < len; k++) sum = (sum + m[at + k]) & 0xFF;
  m[at + field] = (256 - sum) & 0xFF;
}

// AML for QEMU's VMBus device, plus a debug write in _STA:
// Scope(\_SB) { Device(VMBS) {
//   OperationRegion(DBGR, SystemIO, 0x5F0, 1) Field(DBGR, ByteAcc, NoLock, Preserve) { DBGB, 8 }
//   Name(STA_, 0x0F) Name(_HID, "VMBus") Name(_UID, 0) Name(_DDN, "VMBUS")
//   Method(_DIS) { And(STA_, 0x0D, STA_) }  Method(_PS0) { Or(STA_, 0x0F, STA_) }
//   Method(_STA) { Store(0x5A, DBGB) Return(STA_) }  Name(_PS3, 0)
//   Name(_CRS, ResourceTemplate() { IRQNoFlags() { 13 } }) } }
function build_vmbus_ssdt(irq = 13) {
  const str = (s) => [...s].map((c) => c.charCodeAt(0));
  const pkg = (body) => {
    const n = body.length + 1;
    if (n < 64) return [n, ...body];
    const n2 = body.length + 2;
    return [0x40 | (n2 & 0xF), n2 >> 4, ...body];
  };
  const name = (seg, val) => [0x08, ...str(seg), ...val];
  const method = (seg, body) => [0x14, ...pkg([...str(seg), 0x00, ...body])];
  // vmbus.sys connects its vector exclusive + edge-triggered, so the IRQ must be edge, exclusive, and outside both
  // the PCI routing pool (5, 9, 10, 11 on SeaBIOS/PIIX) and the legacy devices (1, 3, 4, 6, 7, 8, 12, 14, 15): 13.
  const mask = 1 << irq;
  const crs = [0x22, mask & 0xFF, mask >> 8, 0x79, 0x00];
  const buffer = [0x11, ...pkg([0x0A, crs.length, ...crs])];
  const dev_body = [
    ...str("VMBS"),
    0x5B, 0x80, ...str("DBGR"), 0x01, 0x0B, DEBUG_PORT & 0xFF, DEBUG_PORT >> 8, 0x01,   // OperationRegion SystemIO
    0x5B, 0x81, ...pkg([...str("DBGR"), 0x01, ...str("DBGB"), 0x08]),                // Field ByteAcc { DBGB, 8 }
    ...name("STA_", [0x0A, 0x0F]),
    ...name("_HID", [0x0D, ...str("VMBus"), 0]),
    ...name("_UID", [0x00]),
    ...name("_DDN", [0x0D, ...str("VMBUS"), 0]),
    ...method("_DIS", [0x7B, ...str("STA_"), 0x0A, 0x0D, ...str("STA_")]),
    ...method("_PS0", [0x7D, ...str("STA_"), 0x0A, 0x0F, ...str("STA_")]),
    ...method("_STA", [0x70, 0x0A, 0x5A, ...str("DBGB"), 0xA4, ...str("STA_")]),
    ...name("_PS3", [0x00]),
    ...name("_CRS", buffer),
  ];
  const device = [0x5B, 0x82, ...pkg(dev_body)];
  const scope = [0x10, ...pkg([0x5C, ...str("_SB_"), ...device])];
  const len = 36 + scope.length;
  const t = new Uint8Array(len);
  t.set(str("SSDT"), 0);
  new DataView(t.buffer).setUint32(4, len, true);
  t[8] = 2;                         // revision
  t.set(str("WPXWEB"), 10);
  t.set(str("WPXVMBUS"), 16);
  new DataView(t.buffer).setUint32(24, 1, true);
  t.set(str("WPX "), 28);
  new DataView(t.buffer).setUint32(32, 1, true);
  t.set(scope, 36);
  fix_checksum(t, 0, len, 9);
  return t;
}

// ---------------- ring buffer channel base ----------------
class Channel {
  constructor(relid, type_guid, instance_guid) {
    this.relid = relid;
    this.connection_id = 0x10 + relid;
    this.type_guid = type_guid;
    this.instance_guid = instance_guid;
    this.is_open = false;
  }
  open(hv, send_pfns, recv_pfns) { this.send = send_pfns; this.recv = recv_pfns; this.is_open = true; }
  close() { this.is_open = false; }
  on_opened(hv) {}

  // ring helpers: ring = pfn list, page 0 is the control page, data follows
  rpa(ring, off) { return ring[1 + (off >> 12)] * 4096 + (off & 0xFFF); }
  rsize(ring) { return (ring.length - 1) * 4096; }
  rread(hv, ring, off, n) {
    const out = new Uint8Array(n), size = this.rsize(ring);
    for (let k = 0; k < n; k++) out[k] = hv.mem[this.rpa(ring, (off + k) % size)];
    return out;
  }
  rwrite(hv, ring, off, bytes) {
    const size = this.rsize(ring);
    for (let k = 0; k < bytes.length; k++) hv.mem[this.rpa(ring, (off + k) % size)] = bytes[k];
  }

  // Read all packets the guest put in its send ring.
  poll(hv) {
    const ctl = this.send[0] * 4096, size = this.rsize(this.send);
    let rd = hv.u32(ctl + 4);
    const wr = hv.u32(ctl);
    let n = 0;
    while (rd !== wr && n++ < 256) {
      const d = this.rread(hv, this.send, rd, 16), dv = new DataView(d.buffer);
      const type = dv.getUint16(0, true), off8 = dv.getUint16(2, true), len8 = dv.getUint16(4, true);
      const flags = dv.getUint16(6, true);
      const trans_lo = dv.getUint32(8, true), trans_hi = dv.getUint32(12, true);
      const total = len8 * 8;
      const pkt = this.rread(hv, this.send, rd, total);
      rd = (rd + total + 8) % size;
      this.on_packet(hv, type, pkt.slice(off8 * 8), flags, [trans_lo, trans_hi]);
    }
    hv.w32(ctl + 4, rd);
  }

  // Write one packet into the guest's receive ring and signal it.
  send_packet(hv, type, payload, trans = [0, 0], flags = 0) {
    const ctl = this.recv[0] * 4096, size = this.rsize(this.recv);
    const wr = hv.u32(ctl), rd = hv.u32(ctl + 4);
    const plen = (16 + payload.length + 7) & ~7;
    const free = wr >= rd ? size - (wr - rd) : rd - wr;
    if (plen + 8 >= free) { hv.log(`relid ${this.relid}: guest ring full, dropping packet`); return false; }
    const pkt = new Uint8Array(plen + 8), dv = new DataView(pkt.buffer);
    dv.setUint16(0, type, true); dv.setUint16(2, 2, true); dv.setUint16(4, plen >> 3, true); dv.setUint16(6, flags, true);
    dv.setUint32(8, trans[0], true); dv.setUint32(12, trans[1], true);
    pkt.set(payload, 16);
    dv.setUint32(plen + 4, wr, true);   // trailing u64 "previous indices": write index in the high dword
    this.rwrite(hv, this.recv, wr, pkt);
    const was_empty = wr === rd;
    hv.w32(ctl, (wr + pkt.length) % size);
    const masked = hv.u32(ctl + 8) !== 0;
    if (was_empty && !masked) hv.signal_channel(this.relid);
    else if (!masked) hv.signal_channel(this.relid);
    return true;
  }
  on_packet() {}
  get_state() { return { send: this.send, recv: this.recv, is_open: this.is_open }; }
  set_state(s) { this.send = s.send; this.recv = s.recv; this.is_open = s.is_open; }
}

// ---------------- synthetic HID (Hyper-V mouse) ----------------
const SYNTHHID = { PROTOCOL_REQUEST: 0, PROTOCOL_RESPONSE: 1, INITIAL_DEVICE_INFO: 2, INITIAL_DEVICE_INFO_ACK: 3, INPUT_REPORT: 4 };

class SynthHid extends Channel {
  constructor(relid, opts = {}) {
    super(relid, "{CFA8B69E-5B4A-4cc0-B98B-8BA1A1F3F95A}", "{58F75A6D-D949-4320-99E1-A2A2576D581C}");
    this.report_desc = opts.report_desc || MOUSE_REPORT_DESC;
    this.pipe = opts.pipe !== false;   // wrap messages in pipe_prt_msg {type=1, size}
    // VMBusHID uses vmbus.sys named-pipe mode (read/write IRPs), so offer the channel as a message pipe.
    if (opts.pipe_offer !== false) { this.chn_flags = 0x10; this.pipe_mode = 4; }
    this.ready = false;
  }
  wrap(msg_type, body) {
    const hdr = new Uint8Array(8 + body.length), dv = new DataView(hdr.buffer);
    dv.setUint32(0, msg_type, true); dv.setUint32(4, body.length, true);
    hdr.set(body, 8);
    if (!this.pipe) return hdr;
    const p = new Uint8Array(8 + hdr.length), pv = new DataView(p.buffer);
    pv.setUint32(0, 1, true); pv.setUint32(4, hdr.length, true);
    p.set(hdr, 8);
    return p;
  }
  on_opened(hv) { hv.log("synthhid: channel open, waiting for protocol request"); }
  on_packet(hv, type, data, flags, trans) {
    let d = data;
    if (this.pipe && d.length >= 8 && new DataView(d.buffer, d.byteOffset).getUint32(0, true) === 1) d = d.slice(8);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const mt = d.length >= 4 ? dv.getUint32(0, true) : -1;
    hv.log(`synthhid <- type ${mt} pkt ${type} flags ${flags} (${data.length} bytes) ${[...data.slice(0, 24)].map((x) => x.toString(16).padStart(2, "0")).join("")}`);
    if (flags & 1) this.send_packet(hv, VM_PKT_COMP, new Uint8Array(0), trans);
    if (mt === SYNTHHID.PROTOCOL_REQUEST) {
      const ver = dv.getUint32(8, true);
      const body = new Uint8Array(8), bv = new DataView(body.buffer);
      bv.setUint32(0, ver, true); body[4] = 1;   // approved
      this.send_packet(hv, VM_PKT_DATA_INBAND, this.wrap(SYNTHHID.PROTOCOL_RESPONSE, body.slice(0, 5)));
      const rd = this.report_desc;
      // hv_input_dev_info { u32 size; u16 vendor, product, version; u16 reserved[11] } = 32 bytes, then the
      // 9-byte HID descriptor, then the report descriptor
      const info = new Uint8Array(32 + 9 + rd.length), iv = new DataView(info.buffer);
      iv.setUint32(0, 32, true); iv.setUint16(4, 0x045E, true); iv.setUint16(6, 0x0621, true); iv.setUint16(8, 1, true);
      info[32] = 9; info[33] = 0x21; iv.setUint16(34, 0x0101, true); info[36] = 0; info[37] = 1; info[38] = 0x22;
      iv.setUint16(39, rd.length, true);
      info.set(rd, 41);
      this.send_packet(hv, VM_PKT_DATA_INBAND, this.wrap(SYNTHHID.INITIAL_DEVICE_INFO, info));
      hv.log(`synthhid: protocol ${ver >>> 16}.${ver & 0xFFFF} approved, device info sent (${rd.length}-byte report descriptor)`);
    } else if (mt === SYNTHHID.INITIAL_DEVICE_INFO_ACK) {
      this.ready = true;
      hv.log("synthhid: device info acknowledged, input ready");
      if (hv.opts.on_input_ready) hv.opts.on_input_ready();
    }
  }
  // x, y in 0..1 (fraction of the guest screen), buttons bit0 = left
  send_mouse(hv, x, y, buttons, wheel = 0) {
    if (!this.is_open) return false;
    const X = Math.max(0, Math.min(0x7FFF, Math.round(x * 0x7FFF)));
    const Y = Math.max(0, Math.min(0x7FFF, Math.round(y * 0x7FFF)));
    const rep = new Uint8Array([buttons & 0x1F, X & 0xFF, X >> 8, Y & 0xFF, Y >> 8, wheel & 0xFF]);
    return this.send_packet(hv, VM_PKT_DATA_INBAND, this.wrap(SYNTHHID.INPUT_REPORT, rep));
  }
  get_state() { return { ...super.get_state(), ready: this.ready }; }
  set_state(s) { super.set_state(s); this.ready = s.ready; }
}

window.WpxHyperV = { HyperV, SynthHid, build_vmbus_ssdt, MOUSE_REPORT_DESC };
})();
