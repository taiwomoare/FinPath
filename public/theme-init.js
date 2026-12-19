// Runs before first paint so a saved dark preference never flashes the light theme.
(function () {
  try {
    document.documentElement.dataset.theme = window.localStorage.getItem("finpath-color-mode") === "dark" ? "dark" : "light";
  } catch (error) {
    document.documentElement.dataset.theme = "light";
  }
}());
