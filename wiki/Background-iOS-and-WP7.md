# Background: iOS 4.1 and Windows Phone 7.8

## The iOS 4.1 demo

The project began with a tweet about running iOS 4.1 in a browser. The author's description, as quoted by the project owner: *"i emulated the kernel in wasm and wrote a simple ARMv7 interpreter that hands off syscalls to the emulated kernel. this approach is more lightweight than full-system emulation."*

That is **userland emulation**: instead of booting a phone, run the (open-source) XNU kernel in WebAssembly and interpret the ARMv7 user programs, forwarding their syscalls to that kernel. It avoids firmware, bootloaders and hardware models.

### Why it does not transfer to Windows Phone

- It needs an open kernel. Windows Phone's NT kernel is closed. The nearest open equivalent, ReactOS, is not compatible with the Windows Phone shell and graphics stack.
- The 8.1 userland is x86 with a large Win32 and graphics layer; a userland emulator would have to reimplement all of it.

So this project uses full-system emulation instead: slower, but the real OS runs unmodified.

## Windows Phone 7.8

The request was for WP7 or WP8 ("preferably 7.8"). The facts found:

- The SDK update **"Windows Phone SDK update for Windows Phone 7.8"** (Microsoft Download Center id 36474, file `WPexpress78_update.exe`) adds two emulator images: a 512 MB one (WP 7.8, build 8858) and a 256 MB one.
- It is a patch: Windows Phone SDK **7.1 or 8.0 must be installed first**.
- A mirror exists on legacyupdate.net.
- The SDK emulators (7.x and 8.x) are x86 virtual machines, which is what makes browser emulation plausible.

This project used the already-installed **8.1** emulator image instead, so 7.8 was not tried. WP7 is a much smaller, Windows CE-derived system and would likely be faster, which makes it attractive for the frame-rate problem. Whether its emulator image needs Hyper-V specific devices to boot is untested.

## Prior art searched

- No public browser port of a Windows Phone image was found.
- A 2016 blog describes booting unmodified Windows Mobile images in QEMU on a MINI2440 board model, stalling at a touchscreen driver.
- BetaWiki documents emulating Windows 8 build 8061 ARM32 under QEMU (patched HAL).
