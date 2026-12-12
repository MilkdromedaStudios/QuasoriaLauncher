/* Hand-edited (not generated). Games that are NOT stored in builds/ but opened straight
   from their own GitHub Pages site, so the launcher always plays their latest version.

   Each site must be on the same https://<owner>.github.io origin as the launcher: then the
   game still loads from "our own site" as far as the browser is concerned, and its saved
   worlds and settings are kept with everything else. Served locally, the launcher opens
   https://<owner>.github.io/<site>/ instead.

   size is only shown in the UI (the live build can grow); rt is its runtime.

   An entry with url instead of site is played on its maker's own site (another github.io
   origin): the launcher links straight to it and keeps nothing of it here. */
window.QUASORIA_LINKED = {
  sources: [
    { id: "aerospace", name: "Aerospace Client", repo: "MilkdromedaStudios/Aerospace-Client", live: true },
    { id: "quasoria", name: "Quasoria Client", repo: "QuasoriaClient/Quasoria-Client", live: true },
  ],
  entries: [
    {
      id: "aerospace-client",
      title: "Aerospace Client",
      family: "aerospace",
      version: "26.3",
      rt: "wasm",
      size: 82549199,
      from: "aerospace",
      owner: "milkdromedastudios",
      site: "Aerospace-Client",
    },
    {
      id: "quasoria-client-chromium",
      title: "Quasoria Client (Chromium base)",
      family: "client",
      version: "26.2",
      rt: "wasm",
      size: 78209354,
      from: "quasoria",
      url: "https://quasoriaclient.github.io/Quasoria-Client/quasoria-chromium.html",
    },
    {
      id: "quasoria-client-zeus",
      title: "Quasoria Client (Zeus base)",
      family: "client",
      version: "26.2",
      rt: "wasm",
      size: 65455837,
      from: "quasoria",
      url: "https://quasoriaclient.github.io/Quasoria-Client/quasoria-zeus.html",
    },
  ],
};
