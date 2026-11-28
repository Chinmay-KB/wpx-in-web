# Input: Why Taps Do Not Work

**Status:** dragging scrolls the Start screen, but tapping a tile does not open the app.

## What the original emulator used

The SDK emulator is a Hyper-V VM. Its keyboard and mouse are **VMBus synthetic HID devices** (`vmbus` is a boot-start driver, `vmbushid` the input driver). QEMU and v86 have no VMBus device model.

## What the image can accept instead

From the SYSTEM hive and driver folder (see [The Windows Phone Image](The-Windows-Phone-Image)):

- `i8042prt`, `kbdclass`, `kbdhid`, `mouhid` and `hidusb` exist but are demand-start, loading only when a matching device is enumerated.
- The mouse class driver is a Windows Phone one (`mouclasswp.sys`), so a mouse is meaningful to the shell.
- There is **no USB host stack**, so a USB tablet in QEMU can never reach the guest.

## What was observed

- **QEMU:** PS/2 mouse and key events and a USB tablet and keyboard sent over QMP produced no visible effect. Those tests ran early (during first-run setup and on a static screen), so they were not conclusive.
- **v86 (a real browser):** the PS/2 mouse **does scroll** the Start screen. So the guest does see PS/2 input.
- **Tap test (headless Edge, DevTools mouse events):** a press and release on the Calendar tile, then screenshots at 5, 20, 45 and 90 seconds. The app never opened.

## Likely cause

v86 provides a **relative** PS/2 mouse, and Windows Phone draws **no cursor**. The guest's pointer position drifts away from the real mouse position, and there is no visual feedback. A drag moves the content wherever the pointer is, so scrolling still works. A click lands on whatever the invisible pointer happens to be over, which is almost never the tile under the real cursor.

This is a hypothesis consistent with the evidence, not a proven cause. Slow frame rates could also delay an app opening, though 90 seconds is longer than a normal app launch at 1-2 frames per second.

## Approaches

1. **Absolute pointing emulated on top of relative motion.** On each press, first drive the guest pointer into a corner with large negative deltas (so its position is known), then move it by a calibrated number of counts to the target, then click. Needs calibration for the guest's pointer acceleration ("enhance pointer precision") and screen mapping, and there is no visible cursor to calibrate against, so tile hover or press effects are the only feedback.
2. **A proper absolute device.** v86 can send absolute mouse coordinates (`mouse-absolute`), but that depends on a guest driver such as the VMware mouse. Windows Phone has no such driver.
3. **Implement a minimal VMBus plus synthetic keyboard/mouse device** in v86 or QEMU. This is the faithful route and the largest piece of work.
4. **Modify the baked disk** to enable another input path (also large and uncertain; driver signing applies).

Approach 1 is the cheapest to try.
