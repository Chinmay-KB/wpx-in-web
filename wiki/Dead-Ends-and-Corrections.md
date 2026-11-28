# Dead Ends and Corrections

An honest log of wrong turns, so nobody repeats them.

## "The guest froze after the Start screen" (wrong)

For a while the Start screen was an unchanging image, and a series of experiments chased a "freeze":

| Variable tried | Result |
|---|---|
| 1 CPU vs 2 CPUs | static in both |
| restricting CPU features to v86's set (no SSSE3/SSE4/POPCNT/AVX...) | static |
| HPET on vs off | static |
| default CPU with everything on, 1 CPU | static |
| attaching a USB tablet and keyboard | static |

Every setup showed byte-identical frames for minutes. The real explanation, found later with an instruction counter and screen-update counter: **an idle Windows Phone draws nothing.** Idle it runs about 3 M instructions per second and updates the screen 0 times per second. The guest was fine, and it responds to the mouse (scrolling works). A single frame, or hashes of an idle screen, cannot distinguish "frozen" from "idle". Measure CPU activity and drive some input.

## Other corrections

- **"Live tiles animate in the browser"** was said from one frame and was unsupported at the time. Live tile animation does happen, but only occasionally while idle.
- **"Snapshot restore works"** was first judged by one restored frame. The real failure was that the snapshot served by the Worker was truncated, so v86 never started. See [VM Snapshot and Disk Delivery](VM-Snapshot-and-Disk-Delivery).
- **The first USB theory** ignored that the image has no USB host drivers.
- **SMP:** the first-run setup stalled with 1 CPU and completed with 2. Whether that was a true hang is unproven (the guest may have been idle waiting on something), but baking with 2 CPUs is harmless and the baked image runs fine on 1.

## Tooling dead ends

- `Mount-DiskImage` and `Mount-VHD` need elevation that an SSH session does not have.
- `qemu-img` from the Android SDK cannot write files over 2 GiB.
- 7-Zip cannot open the image's NTFS volume.
- PowerShell 5.1 cannot set a `Range` header on `Invoke-WebRequest`.
- Headless Edge `--virtual-time-budget` hangs with a live emulator.
- Python's default user agent is blocked by Cloudflare (error 1010).
- Streaming multiple R2 objects through one Worker response truncates.

## Lessons

1. Measure over time, not one frame. Hash screenshots and read counters.
2. Compare served bytes (hash), not just headers.
3. Test the exact configuration you will ship (same disk mode, same snapshot).
4. Check the claim you are about to repeat; several early "done" statements were wrong.
