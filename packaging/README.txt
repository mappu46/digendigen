DIGEN RENDER — READY TO USE
===========================

START
-----
1. Extract the complete folder if you received a ZIP.
2. Double-click "Start Digen Render.bat".
3. Your browser opens when the local app is ready.
4. Keep the launcher window open while using the app. Close that window to
   stop the app.

No Node.js, Git, npm, or developer setup is required. The app runs locally on
this computer and is not published to a hosting service. It is intended for
64-bit Windows 10/11 with a modern browser.
The required Node.js runtime is bundled in runtime\node.exe; see
THIRD-PARTY-NOTICES.txt for its license and notices.
The included lang_*.txt files provide the English and Japanese interface
translations. Keep them beside the launcher when moving or sharing the app.

UPDATES
-------
When a new version is published, a green "Update available" button appears at
the top of the page. Click it and wait: the app downloads the new version,
restarts, and reloads the page by itself. Keep the black launcher window open.

Updates replace the program only. Your token, prompts, settings, and rendered
images stay as they are. Finish or cancel any running renders first.

FIRST RUN
---------
This is a clean copy: it contains no saved Digen token, prompts, personal
models, settings, or render history. On first launch, the app creates its own
fresh local data files and built-in starter model list. Those starter models
are the app's defaults, not copied personal model settings. Enter your own Digen
token in the app to use Digen rendering features. An internet connection and
a working Digen account are required for rendering.

Files you create are kept beside the app:
  data\       Your local settings, token, and saved prompts
  output\     Rendered images (the default destination)

Keep the whole folder together. To move the app, stop it first and move the
folder; your settings and renders move with it. To give someone a fresh copy,
send the original ZIP again rather than a folder that has already been used.

TROUBLESHOOTING
---------------
If the browser does not open, check server-error.log in this folder and open
the local address printed in the launcher window. The launcher tries a free
local port between 3210 and 3230. Keep the launcher window open while using
the app.
