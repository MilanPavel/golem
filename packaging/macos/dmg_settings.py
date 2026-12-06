# dmgbuild settings for the Golem DMG window (scripts/package_app.sh dmg passes -D app=... -D background=...).
# The layout comes from golem-docs/mocks/install/dmg.html: a 600 x 400 window, the background drawn
# by dmg-background.html, Golem.app centered at 170,214 and the Applications link at 430,214.
# dmgbuild writes the .DS_Store itself, so no Finder, no AppleScript and no GUI session are needed.
import os.path

app = defines["app"]  # noqa: F821  (dmgbuild puts -D values in `defines`)

format = "ULMO"  # lzma, as before; opens on macOS 10.15 and later
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
background = defines["background"]  # noqa: F821
icon_locations = {os.path.basename(app): (170, 214), "Applications": (430, 214)}
window_rect = ((200, 120), (600, 400))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
icon_size = 128
text_size = 13
arrange_by = None
