# Options

## Dev server

`UNDROID_OPEN=0` serves without opening a browser. `UNDROID_PORT` changes the port, which is 8788 by default. `UNDROID_TEST_HOOKS=1` turns on the page's test parameters: `autotap=` (taps on the screen) and `installapk=` (an APK from this server). Leave it off otherwise, since any site can link to them.

## Page query parameters

| query | |
| --- | --- |
| `cpus=2` or `cpus=4` | vCPUs. Default 4. |
| `mem=1024` or `mem=2048` | guest RAM in MiB. Default 2048, or 1024 on a device with 4 GB of memory or less. Safari and Firefox do not tell the page how much there is; there, only phones get 1024. |
| `screen=<id>` | a screen from the table below. Default `360x640`. |
| `px=exact` | the screen's real pixels and density. Default scaled: 540 px wide at the density that keeps the size in dp. |
| `screen=WxH@DPI` | any portrait screen, in pixels and dpi (width 240-1440, height 320-3200, 120-640 dpi) |
| `net=0` | do not attach a network relay |
| `sound=0` | no sound card |
| `wayland=0` | scan out through KMS instead of Wayland |
| `idle=1` | draw the page and do not boot |

What a visitor picks on the page for `cpus`, `mem`, `screen`, `px` and `net` is kept in the browser and used on a visit without any of them. An address that has one of them is used as it is.

## Screens

The presets live in `web/screen.js`. Each phone uses its default resolution and the density Android ships with. "est." marks a density inferred from related phones, not read from the phone's firmware.

| id | screen | exact | dp | density |
| --- | --- | --- | --- | --- |
| `360x640` | 360×640 dp | 720x1280 at 320 | 360×640 | |
| `360x800` | 360×800 dp | 720x1600 at 320 | 360×800 | |
| `411x914` | 411×914 dp | 1080x2400 at 420 | 411×914 | |
| `pixel-11` | Pixel 11 | 1080x2424 at 420 | 411×923 | est. (Pixel 9, 10 and 10a are 420) |
| `pixel-11-pro` | Pixel 11 Pro | 1080x2410 at 420 | 411×918 | firmware (beta build), default High resolution |
| `pixel-11-pro-xl` | Pixel 11 Pro XL | 1080x2404 at 390 | 443×986 | firmware, default High resolution |
| `pixel-10` | Pixel 10 | 1080x2424 at 420 | 411×923 | firmware, Android Studio |
| `pixel-10a` | Pixel 10a | 1080x2424 at 420 | 411×923 | LineageOS tree, Android Studio |
| `galaxy-s26` | Galaxy S26 | 1080x2340 at 480 | 360×780 | est. (Galaxy S25 firmware, viewport sites) |
| `galaxy-s26-plus` | Galaxy S26+ | 1080x2340 at 450 | 384×832 | est. (Galaxy S25+, S26 Ultra) |
| `galaxy-s26-ultra` | Galaxy S26 Ultra | 1080x2340 at 450 | 384×832 | firmware, default FHD+ |
| `galaxy-a57` | Galaxy A57 | 1080x2340 at 450 | 384×832 | est. (Galaxy A-series) |
| `galaxy-a37` | Galaxy A37 | 1080x2340 at 450 | 384×832 | est. (Galaxy A-series) |
| `galaxy-a17` | Galaxy A17 | 1080x2340 at 450 | 384×832 | est. (one viewport site; another disagrees) |
| `redmi-note-15` | Redmi Note 15 5G | 1080x2392 at 450 | 384×850 | firmware (China ROM) |
| `oneplus-15` | OnePlus 15 | 1080x2354 at 480 | 360×785 | firmware, default FHD+ |
| `moto-g57` | moto g57 | 1080x2400 at 390 | 443×985 | firmware |

A size given as `WxH@DPI` that equals a screen in the table opens as the first such screen.
