// Runs in <head> before the first paint, so a saved dark choice never flashes the light theme (pilot plan item 8).
// Light is the default for everyone (PO, 2026-11-19); the device's dark setting is no longer followed. Only an explicit
// "dark" saved per device in localStorage turns dark on. app/operations-theme.tsx calls window.__rmc2ApplyTheme after a change.
export const THEME_KEY = 'rmc2-theme';
export const themeScript = `(function(){var d=document.documentElement;
function pref(){try{return localStorage.getItem('${THEME_KEY}')==='dark'?'dark':'light'}catch(e){return 'light'}}
function apply(){var p=pref();d.setAttribute('data-theme',p);d.setAttribute('data-theme-choice',p);}
apply();window.__rmc2ApplyTheme=apply;})();`;
