export function createGoogleLoader(browserWindow, browserDocument, timeoutMs = 10000) {
  let pending;
  return function load() {
    if (browserWindow.google?.accounts?.id) return Promise.resolve();
    if (pending) return pending;
    pending = new Promise((resolve, reject) => {
      const script = browserDocument.createElement("script");
      const fail = () => {
        browserWindow.clearTimeout(timer);
        script.onload = script.onerror = null;
        script.remove();
        reject(new Error("Google sign-in unavailable"));
      };
      const timer = browserWindow.setTimeout(fail, timeoutMs);
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = () => {
        if (!browserWindow.google?.accounts?.id) { fail(); return; }
        browserWindow.clearTimeout(timer);
        script.onload = script.onerror = null;
        resolve();
      };
      script.onerror = fail;
      browserDocument.head.appendChild(script);
    }).catch(error => { pending = null; throw error; });
    return pending;
  };
}

let loader;
export function loadGoogle() {
  loader ??= createGoogleLoader(window, document);
  return loader();
}
