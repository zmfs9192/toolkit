// toolkit — Tauri bridge: implements the same `window.toolkit` API the
// Electron preload used to provide, on top of Tauri `invoke` commands.
// No-ops entirely when `window.__TAURI__` is absent (Electron build),
// so this file is safe to ship in both builds. UI code (app.js) is
// unchanged and keeps calling window.toolkit.* exactly as before.
(function () {
  'use strict';
  if (!window.__TAURI__ || !window.__TAURI__.core || !window.__TAURI__.core.invoke) return;
  var invoke = window.__TAURI__.core.invoke;
  var listen = window.__TAURI__.event.listen;
  function on(event, fn) {
    try { listen(event, function (e) { fn(e.payload); }); } catch (err) { /* ignore */ }
  }
  window.toolkit = {
    loadState: function () { return invoke('load_state'); },
    saveState: function (state) { return invoke('save_state', { state: state }); },
    appInfo: function () { return invoke('app_info'); },
    sysStats: function () { return invoke('sys_stats'); },
    exportJson: function (filename, content) { return invoke('export_json', { filename: filename, content: content }); },
    importJson: function () { return invoke('import_json'); },
    openExternal: function (url) { return invoke('open_external', { url: url }); },
    openPath: function (target) { return invoke('open_path', { target: target }); },
    checkForUpdates: function () { return invoke('check_for_updates'); },
    downloadUpdate: function () { return invoke('download_update'); },
    quitAndInstall: function () { return invoke('quit_and_install'); },
    getUpdateInfo: function () { return invoke('get_update_info'); },
    getUpdateConfig: function () { return invoke('get_update_config'); },
    llmCall: function (args) { return invoke('llm_call', { args: args }); },
    cancelLlm: function (callId) { return invoke('cancel_llm', { call_id: callId }); },
    probeEndpoint: function (args) { return invoke('probe_endpoint', { endpoint: args.endpoint, api_key: args.apiKey }); },
    httpGet: function (url) { return invoke('http_get', { url: url }); },
    httpRequest: function (args) { return invoke('http_request', { args: args }); },
    githubFetch: function (path) { return invoke('github_fetch', { path: path }); },
    execSafe: function (cmd, opts) { return invoke('exec_safe', { cmd: cmd, opts: opts || {} }); },
    gitClone: function (slug) { return invoke('git_clone', { slug: slug }); },
    gitPull: function (dir) { return invoke('git_pull', { dir: dir }); },
    pioneerStatus: function () { return invoke('pioneer_status'); },
    pioneerLogin: function (u, p) { return invoke('pioneer_login', { username: u, password: p }); },
    pioneerLogout: function (clear) { return invoke('pioneer_logout', { clear: !!clear }); },
    pioneerRegions: function () { return invoke('pioneer_regions'); },
    pioneerConnect: function (id, opts) { return invoke('pioneer_connect', { id: id, opts: opts || {} }); },
    pioneerDisconnect: function () { return invoke('pioneer_disconnect'); },
    pioneerSetMode: function (mode) { return invoke('pioneer_set_mode', { mode: mode }); },
    pioneerTrojanConnect: function (host, port, pass, sni) { return invoke('pioneer_trojan_connect', { host: host, port: port, password: pass, sni: sni || '' }); },
    pioneerIpCheck: function () { return invoke('pioneer_ip_check'); },
    pioneerSysProxy: function () { return invoke('pioneer_sysproxy'); },
    pioneerSetSysProxy: function (enable) { return invoke('pioneer_set_sysproxy', { enable: !!enable }); },
    pioneerTcpProbe: function (host, port) { return invoke('pioneer_tcp_probe', { host: host, port: port }); },
    pioneerSubFetch: function (url) { return invoke('pioneer_sub_fetch', { url: url }); },
    remoteStatus: function () { return invoke('remote_status'); },
    remoteSetConfig: function (cfg) { return invoke('remote_set_config', { cfg: cfg }); },
    remoteCreateClient: function (args) { return invoke('remote_create_client', { args: args }); },
    remoteRevokeClient: function (id) { return invoke('remote_revoke_client', { id: id }); },
    remoteApproveSession: function (id, minutes) { return invoke('remote_approve_session', { id: id, minutes: minutes }); },
    remoteRejectSession: function (id) { return invoke('remote_reject_session', { id: id }); },
    remoteDisconnectSession: function (id) { return invoke('remote_disconnect_session', { id: id }); },
    remoteExtendSession: function (id, minutes) { return invoke('remote_extend_session', { id: id, minutes: minutes }); },
    remoteKillAll: function () { return invoke('remote_kill_all'); },
    remoteScreenshot: function () { return invoke('remote_screenshot'); },
    onRemoteEvent: function (fn) { on('toolkit:remote-event', fn); },
    winMin: function () { return invoke('win_min'); },
    winMax: function () { return invoke('win_max'); },
    winClose: function () { return invoke('win_close'); },
    onUpdateAvailable: function (fn) { on('toolkit:update-available', fn); },
    onUpdateNotAvailable: function (fn) { on('toolkit:update-not-available', fn); },
    onUpdateError: function (fn) { on('toolkit:update-error', fn); },
    onUpdateDownloaded: function (fn) { on('toolkit:update-downloaded', fn); },
    onUpdateProgress: function (fn) { on('toolkit:update-progress', fn); },
  };
})();
