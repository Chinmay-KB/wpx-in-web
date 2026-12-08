# wpx-in-web

**Goal:** run a real **Windows Phone 8.1** system image inside a web browser, as a non-commercial proof of concept.

Live demo: <https://wpx.chinmaykabi.com> (view and scroll only for now)

The idea started from a tweet showing iOS 4.1 running in a browser. This project asks whether the same is possible for Windows Phone. Short answer: **yes, the OS boots and renders in a browser**, but it is slow and not yet interactive.

## Where things stand

| Area | State |
|---|---|
| Get a Windows Phone image | Done (SDK emulator image, WP 8.1, x86) |
| Boot it natively (QEMU) | Done |
| Boot it in a browser (v86 / WebAssembly) | Done |
| Fast start (VM snapshot) | Done: Start screen in seconds, ~117 MB download |
| Hosting | Done: Cloudflare Worker + R2 |
| Scrolling the Start screen | Works |
| Tapping tiles / opening apps | **Not working** |
| Frame rate | **Poor** (about 1-2 screen updates per second while scrolling) |

## Pages

1. [Overview and Architecture](Overview-and-Architecture)
2. [The Windows Phone Image](The-Windows-Phone-Image)
3. [Booting Natively in QEMU](Booting-Natively-in-QEMU)
4. [Running in the Browser (v86)](Running-in-the-Browser-v86)
5. [VM Snapshot and Disk Delivery](VM-Snapshot-and-Disk-Delivery)
6. [Hosting on Cloudflare](Hosting-on-Cloudflare)
7. [Performance and Frame Rate](Performance-and-Frame-Rate)
8. [Touch Input via Hyper-V](Touch-Input-via-Hyper-V)
9. [Input: Why Taps Did Not Work (PS/2 era)](Input-Why-Taps-Do-Not-Work)
10. [Dead Ends and Corrections](Dead-Ends-and-Corrections)
11. [Reproducing the Build](Reproducing-the-Build)
12. [Open Problems and Next Steps](Open-Problems-and-Next-Steps)
13. [Background: iOS 4.1 and Windows Phone 7.8](Background-iOS-and-WP7)

## A note on the image

The Windows Phone system image belongs to Microsoft. It is **not** in this repository. The hosted demo serves it publicly, so it may be taken down. See [Overview and Architecture](Overview-and-Architecture).
