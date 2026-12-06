/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-619edae6'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "registerSW.js",
    "revision": "1872c500de691dce40960bb85481de07"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "6a8032dd9cba36c8259c67b7c73f4a61"
  }, {
    "url": "pwa-512x512.png",
    "revision": "4b70c6061b340b87d72990b46438aaa6"
  }, {
    "url": "pwa-192x192.png",
    "revision": "16d9e8f0121f98cd05862fbe54791d6f"
  }, {
    "url": "index.html",
    "revision": "1f99cc6554229facc61986aff57d74ed"
  }, {
    "url": "icon.svg",
    "revision": "0be40850590fa2c924d4d2e78265176a"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "6c785f27e78c7c52f9699b2b1cbe5fde"
  }, {
    "url": "styles/layout.css",
    "revision": "7526b6aed9476ada1134ed2d8a1a1d63"
  }, {
    "url": "styles/components.css",
    "revision": "a0ae5553ca9dc779b0a3f47ec2fff6aa"
  }, {
    "url": "styles/base.css",
    "revision": "8f201da5b064be5f15b7c7bda78b27ea"
  }, {
    "url": "src/assets/images/kryo_server_citadel_1795100560770.jpg",
    "revision": "1ad9f01484ce6298d5c834060c5052c1"
  }, {
    "url": "src/assets/images/kryo_hero_backdrop_1795100561700.jpg",
    "revision": "bdf16f2ffbf81ccb7eecb69deb8be029"
  }, {
    "url": "src/assets/images/kryo_avatar_player_1795100562000.jpg",
    "revision": "eff7da3491408e5c97087f2a1af3aa99"
  }, {
    "url": "js/web-bridge.js",
    "revision": "b00037c992b75b12ed248659e2ba8e96"
  }, {
    "url": "js/tour.js",
    "revision": "d7b78326c15020bc192d7da3646c13dd"
  }, {
    "url": "js/skin-preview.js",
    "revision": "139cbbfa1e4b496f43a37756b385b242"
  }, {
    "url": "js/router.js",
    "revision": "fd2819059a01be2d56db8d86600b58a8"
  }, {
    "url": "js/resourcepack-inspector.js",
    "revision": "5e853d0320415faf3ff594f54905ea81"
  }, {
    "url": "js/pwa.js",
    "revision": "4901ed64b43294c5ffdc84b9de29a5fc"
  }, {
    "url": "js/perf-engine.js",
    "revision": "f50d91dd843845cd47e97bdf81057228"
  }, {
    "url": "js/mod-inspector.js",
    "revision": "dfe6fead975c10b55beb9f2eb02238bc"
  }, {
    "url": "js/icons.js",
    "revision": "a42f55bc797a13db0071201fa7deb8eb"
  }, {
    "url": "js/i18n.js",
    "revision": "bf759d3f2f680fc2e978d29417cbd024"
  }, {
    "url": "js/core.js",
    "revision": "9e708a1d2a56488b84bc4bbf1ae1807c"
  }, {
    "url": "js/app.js",
    "revision": "19beeb5f4185f93e9fca83ed2b882124"
  }, {
    "url": "js/api.js",
    "revision": "14cf45e61572b52e51833f6db24e55b2"
  }, {
    "url": "js/views/versions.js",
    "revision": "c1bf6ad3fada36ca61858ff866a31e98"
  }, {
    "url": "js/views/skins.js",
    "revision": "41d4e21b8cb9026c70424d7df6e3e48e"
  }, {
    "url": "js/views/settings.js",
    "revision": "3a17a519162fb0afbe40ea15c40b45cc"
  }, {
    "url": "js/views/resourcepacks.js",
    "revision": "c8ca39ef574954adff3a0fc027abe110"
  }, {
    "url": "js/views/ram.js",
    "revision": "bb807ed144db596cfd177ea24b7bb0c8"
  }, {
    "url": "js/views/players.js",
    "revision": "e00de12ef6dc7ea9df578f7be1fff736"
  }, {
    "url": "js/views/performance.js",
    "revision": "6b5c60aacc921b6be7238806ca86c265"
  }, {
    "url": "js/views/new-install.js",
    "revision": "4e23171b0bb6f8a75e7c2c895550d775"
  }, {
    "url": "js/views/mods.js",
    "revision": "3dbdb4999492382a19bd7f93b5fc5db5"
  }, {
    "url": "js/views/loader-common.js",
    "revision": "44f79f593ca7284b51d9a88588818330"
  }, {
    "url": "js/views/java.js",
    "revision": "00988fa04a3539876b48558a544b66a2"
  }, {
    "url": "js/views/installations.js",
    "revision": "9dd594c26e11d226ac0dc6ae2d6a91b5"
  }, {
    "url": "js/views/home.js",
    "revision": "28d510e20b09eb734b8d81cf0c2db350"
  }, {
    "url": "js/views/forge.js",
    "revision": "adcda18c6ef4824f56301a9042cd3041"
  }, {
    "url": "js/views/folders.js",
    "revision": "586661d0ffc0cdcdb4eeebe105b928ae"
  }, {
    "url": "js/views/fabric.js",
    "revision": "cd7e6c9f36e8c3dcb4d9b7bbb20db61e"
  }, {
    "url": "js/views/accounts.js",
    "revision": "de799ae67d8ceab80d7fb8b574ea46f0"
  }, {
    "url": "assets/pan-logo.png",
    "revision": null
  }, {
    "url": "assets/Pan-Launcher.ico",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "6c785f27e78c7c52f9699b2b1cbe5fde"
  }, {
    "url": "icon.svg",
    "revision": "0be40850590fa2c924d4d2e78265176a"
  }, {
    "url": "pwa-192x192.png",
    "revision": "16d9e8f0121f98cd05862fbe54791d6f"
  }, {
    "url": "pwa-512x512.png",
    "revision": "4b70c6061b340b87d72990b46438aaa6"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "6a8032dd9cba36c8259c67b7c73f4a61"
  }, {
    "url": "assets/Pan-Launcher.icns",
    "revision": "8f37e01931b2debf378caa14d4657bca"
  }, {
    "url": "assets/Pan-Launcher.ico",
    "revision": "6edb83ca6921044d00b7ca245021f1b4"
  }, {
    "url": "assets/pan-logo.png",
    "revision": "4b70c6061b340b87d72990b46438aaa6"
  }, {
    "url": "manifest.webmanifest",
    "revision": "2112926863d823007589686a5084ff7c"
  }], {});
  workbox.cleanupOutdatedCaches();

}));
