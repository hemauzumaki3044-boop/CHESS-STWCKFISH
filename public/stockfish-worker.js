/* Same-origin Web Worker bootstrapper for Stockfish 16 WASM / Stockfish 10 JS CDN builds */
/* Query param ?script=<encoded-js-url>, hash #<encoded-wasm-url>,worker for Stockfish 16 locateFile */
(function () {
  try {
    var params = new URLSearchParams(self.location.search);
    var scriptUrl = params.get('script');
    if (!scriptUrl) {
      throw new Error('Missing engine script URL');
    }
    importScripts(scriptUrl);
  } catch (err) {
    self.postMessage('__WORKER_LOAD_ERROR__ ' + (err && err.message ? err.message : String(err)));
  }
})();
