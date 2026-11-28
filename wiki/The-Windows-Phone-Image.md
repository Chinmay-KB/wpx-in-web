# The Windows Phone Image

## Where it comes from

The Windows Phone SDK ships an emulator image. This project used the **8.1** one:

```
C:\Program Files (x86)\Microsoft SDKs\Windows Phone\v8.1\Emulation\Images\flash.vhd
```

- Dynamic VHD, **10 GB virtual**, about **1.5 GB** actually used (1,603,280,896 bytes, dated 2014-04-18).
- The SDK also keeps a per-user copy plus a differencing disk under `%LOCALAPPDATA%\Microsoft\XDE\8.1\` (`dd.480x800.512.vhd` and an `.avhd`). The base `flash.vhd` is the one to use.
- `dd.480x800.512` means the emulator profile is 480x800 with 512 MB of RAM.

The SDK emulator is an **x86 Hyper-V virtual machine**, which is why this works at all: an x86 image can be run by an x86 emulator, while a real phone image would be ARM.

## Layout

MBR partition table (not GPT, not UEFI):

| # | Type | Size | Notes |
|---|---|---|---|
| Primary 0 | NTFS (0x07) | 32 MB | bootable |
| Primary 1 | FAT32 (0x0B) | 10 MB | |
| Primary 2 | 0x4D | 1 MB | |
| Extended | 0x05 | 10,196 MB | holds the logical partitions below |
| Logical 0 | NTFS | 2,282 MB | the OS |
| Logical 1 | FAT32 | 2,304 MB | EFI system partition: `bootmgr`, `boot\bcd`, `EFI\Microsoft\Boot`, `Windows\Packages` |
| Logical 2 | 0x70 | 1 MB | |
| Logical 3 | NTFS | 5,608 MB | data |

The OS partition holds the familiar Windows Phone folders: `Windows`, `PROGRAMS`, `PROGRAM FILES`, `ProgramData`, `Data`, `USERS`, `AppInstall`, `CommonFiles`, `CrashDump`, `CriticalData`, `DPP`, `EFIESP`, `PreservedData`.

`ntoskrnl.exe` and `ntdll.dll` have PE machine type `0x14c`, which is **i386**. The image boots through legacy BIOS even though the layout mimics a UEFI phone.

## Getting at it (tooling notes)

- **Mounting the VHD needs elevation.** `Mount-DiskImage` failed with "A required privilege is not held by the client". Over SSH the session has a filtered token (Administrators group is "deny only", medium integrity), so even `Mount-VHD` (Hyper-V cmdlet) failed with `0x80070522`.
- **`qemu-img` from the Android SDK cannot write raw files larger than 2 GiB** on the test machine (I/O error at sector 4759552). `tools/vhd2raw.py` replaces it: it walks the VHD block allocation table and writes a sparse raw image.
- **7-Zip could list the FAT partition but not open the NTFS volume.** `pytsk3` (The Sleuth Kit) reads it fine, which is how the folder list and the kernel's machine type were checked.

## Inside the SYSTEM registry hive

Read from `Windows\System32\config\SYSTEM` (copied out, read with `python-registry`):

| Driver | Start | Meaning |
|---|---|---|
| `vmbus` | 0 (boot) | Hyper-V VMBus, expected by the image but the image boots without it |
| `vmbushid` | 3 (demand) | Hyper-V synthetic keyboard/mouse, the input path the original emulator used |
| `i8042prt`, `kbdclass`, `kbdhid`, `mouhid`, `hidusb` | 3 (demand) | PS/2 and USB HID, only load when a device is enumerated |
| `mouclass` | 3 | image path is `mouclasswp.sys` (a Windows Phone specific mouse class driver) |
| `KbdWPRoot` | 1 (system) | Windows Phone keyboard root |

There are **no USB host controller drivers** (no hub or controller drivers, only `HIDUSB`, `BTHUSB` and the USB *function* classes).

See [Input](Input-Why-Taps-Do-Not-Work) for what this means.
