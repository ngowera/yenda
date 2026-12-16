const startupGate = document.querySelector("#startupGate");
const authGate = document.querySelector("#authGate");
const startupTitle = document.querySelector("#startupTitle");
const startupMessage = document.querySelector("#startupMessage");
const startupReload = document.querySelector("#startupReload");

startupReload.addEventListener("click", () => window.location.reload());

window.setTimeout(() => {
  if (window.__YENDA_APP_READY__) return;
  startupTitle.textContent = "Yenda Pay couldn’t start";
  startupMessage.textContent = "The dashboard could not load its secure connection. Check your internet connection and reload the page.";
  startupReload.hidden = false;
}, 8000);

window.addEventListener("yenda-app-ready", () => {
  startupGate.hidden = true;
  authGate.hidden = !document.querySelector(".app-shell").hidden;
});
