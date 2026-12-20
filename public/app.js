(function () {
  "use strict";

  const root = document.documentElement;
  const themeButton = document.querySelector("[data-theme-toggle]");
  // Light "sage" is the default look; dark is an opt-in saved per browser.
  const storedTheme = window.localStorage.getItem("finpath-color-mode");
  const theme = storedTheme === "dark" ? "dark" : "light";

  function setTheme(value) {
    const changed = root.dataset.theme !== value;
    root.dataset.theme = value;
    window.localStorage.setItem("finpath-color-mode", value);
    if (themeButton) {
      themeButton.setAttribute("aria-label", value === "dark" ? "Switch to light mode" : "Switch to dark mode");
    }
    if (changed) document.dispatchEvent(new CustomEvent("finpath:themechange", { detail: { theme: value } }));
  }

  setTheme(theme);
  if (themeButton) {
    themeButton.addEventListener("click", function () {
      setTheme(root.dataset.theme === "light" ? "dark" : "light");
    });
  }

  const debtForm = document.querySelector("[data-live-debt-form]");
  const debtTotal = document.getElementById("debtLiveTotal");
  if (debtForm && debtTotal) {
    const formatCurrency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
    debtForm.addEventListener("input", function () {
      let total = 0;
      debtForm.querySelectorAll("input[name^='debt_']").forEach(function (field) {
        const value = Number(field.value);
        if (Number.isFinite(value) && value >= 0) total += value;
      });
      debtTotal.textContent = formatCurrency.format(total);
    });
  }

  const moneyFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function parseMoney(text) {
    const match = String(text).trim().match(/^-?\$[\d,]+(?:\.\d{2})?$/);
    if (!match) return null;
    return Number(match[0].replace(/[$,]/g, ""));
  }

  function animateMoney(element) {
    const end = parseMoney(element.textContent);
    if (end === null || reduceMotion) return;
    const start = 0;
    const duration = 900;
    const started = performance.now();
    element.classList.add("balance-animating");
    function tick(now) {
      const progress = Math.min((now - started) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      element.textContent = moneyFormatter.format(start + (end - start) * eased);
      if (progress < 1) requestAnimationFrame(tick);
      else {
        element.textContent = moneyFormatter.format(end);
        element.classList.remove("balance-animating");
      }
    }
    requestAnimationFrame(tick);
  }

  document.querySelectorAll(".signal-value, .stat strong, .focus-command-card strong, .signal-row strong, .allocation-totals strong, .allocation-link strong, .statement-summary strong, .statement-list strong, .balance-amount, .capture-row > strong, .activity-row > strong, .bill-summary strong, .bill-card > strong, .upcoming-row > strong, .vehicle-balance").forEach(animateMoney);

  function fitDonutAmount(amount) {
    amount.style.fontSize = "";
    const availableWidth = amount.parentElement.clientWidth;
    const naturalWidth = amount.scrollWidth;
    if (availableWidth && naturalWidth > availableWidth) {
      const currentSize = Number.parseFloat(window.getComputedStyle(amount).fontSize);
      amount.style.fontSize = `${currentSize * availableWidth / naturalWidth}px`;
    }
  }

  const donutAmounts = document.querySelectorAll(".donut-center strong");
  donutAmounts.forEach(fitDonutAmount);
  if (donutAmounts.length && "ResizeObserver" in window) {
    const donutResizeObserver = new ResizeObserver(function () {
      donutAmounts.forEach(fitDonutAmount);
    });
    document.querySelectorAll(".donut-wrap").forEach(function (wrap) {
      donutResizeObserver.observe(wrap);
    });
  }

  function animateProgress(element) {
    if (reduceMotion) return;
    const end = Number(element.getAttribute("value"));
    if (!Number.isFinite(end) || end <= 0) return;
    const duration = 850;
    const started = performance.now();
    element.value = 0;
    function tick(now) {
      const progress = Math.min((now - started) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      element.value = end * eased;
      if (progress < 1) requestAnimationFrame(tick);
      else element.value = end;
    }
    requestAnimationFrame(tick);
  }

  document.querySelectorAll("progress[data-animated-progress]").forEach(animateProgress);

  document.querySelectorAll(".modal-tabs").forEach(function (tabs) {
    const links = Array.from(tabs.querySelectorAll("a[href^='#']"));
    const panels = links.map(function (link) {
      return document.querySelector(link.getAttribute("href"));
    }).filter(Boolean);
    function activate(link) {
      links.forEach(function (item) { item.classList.toggle("active", item === link); });
      panels.forEach(function (panel) {
        panel.hidden = "#" + panel.id !== link.getAttribute("href");
      });
    }
    links.forEach(function (link) {
      link.addEventListener("click", function (event) {
        event.preventDefault();
        activate(link);
      });
    });
    if (links[0]) activate(links[0]);
  });

  function icon(name) {
    const element = document.createElement("span");
    element.className = "ui-icon icon-" + String(name).replace(/[^a-z0-9-]/gi, "");
    element.setAttribute("aria-hidden", "true");
    return element;
  }

  document.querySelectorAll("[data-month-focus]").forEach(function (form) {
    const field = form.querySelector("input[type='month'][name='month']");
    if (!field) return;
    field.addEventListener("click", function () {
      if (typeof field.showPicker === "function") field.showPicker();
    });
    field.addEventListener("change", function () {
      if (field.value) form.requestSubmit();
    });
  });

  // Modals rendered inside cards or headers can inherit a transformed/filtered ancestor as their
  // containing block, which breaks fixed positioning on small screens. Hoist them to <body>.
  document.querySelectorAll(".modal").forEach(function (modal) {
    if (modal.parentElement !== document.body) document.body.appendChild(modal);
  });

  let backdrop = null;
  let openModal = null;
  let returnFocus = null;
  let closeTimer = null;

  function cleanupModal(modal, focusTarget) {
    modal.classList.remove("show", "modal-visible");
    modal.setAttribute("aria-hidden", "true");
    modal.removeAttribute("aria-modal");
    document.body.classList.remove("modal-open");
    if (backdrop) {
      backdrop.classList.remove("show");
      backdrop.remove();
      backdrop = null;
    }
    openModal = null;
    returnFocus = null;
    if (focusTarget) focusTarget.focus();
  }

  function closeModal({ immediate = false } = {}) {
    if (!openModal) return;
    if (closeTimer) window.clearTimeout(closeTimer);
    const focusTarget = returnFocus;
    const modal = openModal;
    if (immediate || reduceMotion) {
      cleanupModal(modal, focusTarget);
      return;
    }
    modal.classList.remove("modal-visible");
    if (backdrop) backdrop.classList.remove("show");
    closeTimer = window.setTimeout(function () {
      cleanupModal(modal, focusTarget);
      closeTimer = null;
    }, 230);
  }

  function showModal(modal, trigger) {
    if (!modal) return;
    closeModal({ immediate: true });
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    returnFocus = trigger || null;
    openModal = modal;
    backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop fade";
    backdrop.addEventListener("click", closeModal);
    document.body.appendChild(backdrop);
    document.body.classList.add("modal-open");
    modal.classList.add("show");
    modal.setAttribute("aria-modal", "true");
    modal.removeAttribute("aria-hidden");
    modal.offsetHeight;
    window.requestAnimationFrame(function () {
      modal.classList.add("modal-visible");
      if (backdrop) backdrop.classList.add("show");
    });
    const focusTarget = modal.querySelector("input, select, button");
    if (focusTarget) focusTarget.focus();
  }

  function modalForTarget(target) {
    if (!target) return null;
    try {
      return document.querySelector(target);
    } catch {
      return null;
    }
  }

  function revealHashTarget(target) {
    const element = modalForTarget(target);
    if (!element || element.getAttribute("role") === "tabpanel") return false;
    if (element.classList.contains("modal")) {
      showModal(element, null);
      return true;
    }
    if (element.tagName === "DETAILS") element.open = true;
    element.setAttribute("tabindex", "-1");
    element.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    element.focus({ preventScroll: true });
    return true;
  }

  function fillAlertPayment(action) {
    const paymentModal = document.getElementById("debtPaymentModal");
    if (!paymentModal) return;
    const account = paymentModal.querySelector("[data-alert-payment-account]");
    const amount = paymentModal.querySelector("[data-alert-payment-amount]");
    const note = paymentModal.querySelector("[data-alert-payment-note]");
    const copy = paymentModal.querySelector("[data-alert-payment-copy]");
    const title = action.dataset.alertTitle || "Smart alert suggested payment";
    if (account && action.dataset.alertDebtId) account.value = action.dataset.alertDebtId;
    if (amount) {
      const cents = Number(action.dataset.alertAmountCents);
      amount.value = Number.isFinite(cents) && cents > 0 ? (cents / 100).toFixed(2) : "";
    }
    if (note) note.value = title.slice(0, 80);
    if (copy) copy.textContent = amount?.value
      ? "This recommendation filled in the card and suggested amount. Adjust anything before saving."
      : "This recommendation selected the card. Add the payment amount you want to apply before saving.";
  }

  function openAlertAction(action, event) {
    const target = action.dataset.alertTarget;
    const modal = modalForTarget(target);
    if (!modal) {
      if (target && action.href && !action.hash) {
        event.preventDefault();
        window.location.href = action.href + target;
        return true;
      }
      return false;
    }
    if (!modal.classList.contains("modal")) {
      event.preventDefault();
      revealHashTarget(target);
      return true;
    }
    event.preventDefault();
    if (action.dataset.alertType === "payment") fillAlertPayment(action);
    showModal(modal, action);
    return true;
  }

  document.querySelectorAll("[data-bs-toggle='modal']").forEach(function (button) {
    button.addEventListener("click", function (event) {
      if (button.tagName === "A") event.preventDefault();
      showModal(document.querySelector(button.dataset.bsTarget), button);
    });
    button.addEventListener("keydown", function (event) {
      if (button.tagName === "A" || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      showModal(document.querySelector(button.dataset.bsTarget), button);
    });
  });
  document.querySelectorAll("[data-bs-dismiss='modal']").forEach(function (button) {
    button.addEventListener("click", closeModal);
  });
  document.querySelectorAll("[data-payday-hurray-dismiss]").forEach(function (button) {
    button.addEventListener("click", function () {
      const token = document.querySelector("meta[name='csrf-token']")?.content || "";
      const body = new URLSearchParams();
      body.set("_csrf", token);
      body.set("focusMonth", button.dataset.focusMonth || "");
      window.fetch("/cashflow/income/payday/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      }).catch(function () {});
    });
  });
  document.querySelectorAll("[data-alert-action]").forEach(function (action) {
    action.addEventListener("click", function (event) {
      openAlertAction(action, event);
    });
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeModal();
  });
  // The modal layer sits above the backdrop, so outside clicks land on the modal element itself.
  // Close only when the press both started and ended outside the dialog (not a text-selection drag).
  let pressStartedOnModal = false;
  document.addEventListener("mousedown", function (event) {
    pressStartedOnModal = Boolean(openModal && event.target === openModal);
  });
  document.addEventListener("click", function (event) {
    if (openModal && pressStartedOnModal && event.target === openModal) closeModal();
    pressStartedOnModal = false;
  });

  // An explicit #target (for example a smart-alert action from another tab) wins over prompts
  // that open on their own; otherwise the page's auto-open prompt is shown.
  const hashOpened = window.location.hash ? revealHashTarget(window.location.hash) : false;
  const autoOpenModal = hashOpened ? null : document.querySelector("[data-auto-open-modal]");
  if (autoOpenModal) showModal(autoOpenModal, null);
  if (autoOpenModal?.hasAttribute("data-celebration")) {
    window.setTimeout(function () {
      autoOpenModal.querySelector(".confetti-burst")?.classList.add("bursting");
    }, 180);
  }

  const reminderModal = document.querySelector("[data-reminder-modal]");
  const reminderTime = document.querySelector("[data-reminder-time]");
  const reminderSave = document.querySelector("[data-reminder-save]");
  if (reminderModal && reminderTime) {
    const storedTime = window.localStorage.getItem("finpath-expense-reminder-time") || "20:00";
    reminderTime.value = storedTime;
    const localNow = new Date();
    const todayKey = localNow.getFullYear() + "-" + String(localNow.getMonth() + 1).padStart(2, "0") + "-" + String(localNow.getDate()).padStart(2, "0");
    const remindedKey = window.localStorage.getItem("finpath-expense-reminder-date");
    const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
    const parts = storedTime.split(":").map(Number);
    const reminderMinutes = (parts[0] || 20) * 60 + (parts[1] || 0);
    if (!autoOpenModal && !hashOpened && remindedKey !== todayKey && nowMinutes >= reminderMinutes) {
      window.setTimeout(function () {
        showModal(reminderModal, null);
        window.localStorage.setItem("finpath-expense-reminder-date", todayKey);
      }, 650);
    }
  }
  if (reminderSave && reminderTime) {
    reminderSave.addEventListener("click", function () {
      window.localStorage.setItem("finpath-expense-reminder-time", reminderTime.value || "20:00");
      closeModal();
    });
  }

  const alertElements = Array.from(document.querySelectorAll("[data-smart-alert]"));
  if (alertElements.length) {
    const archivedAlertKey = "finpath-smart-alert-archive";
    const csrfToken = document.querySelector("meta[name='csrf-token']")?.getAttribute("content") || "";
    function archivedAlerts() {
      try {
        const parsed = JSON.parse(window.localStorage.getItem(archivedAlertKey) || "[]");
        return Array.isArray(parsed) ? parsed.filter(function (id) { return typeof id === "string" && id; }) : [];
      } catch (error) {
        return [];
      }
    }
    function persistArchivedAlert(id) {
      if (!csrfToken || !id) return;
      window.fetch("/alerts/" + encodeURIComponent(id) + "/dismiss", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: "_csrf=" + encodeURIComponent(csrfToken),
      }).catch(function () {});
    }
    function archiveAlert(id) {
      if (!id) return;
      const archived = new Set(archivedAlerts());
      archived.add(id);
      window.localStorage.setItem(archivedAlertKey, JSON.stringify(Array.from(archived).slice(-250)));
      persistArchivedAlert(id);
    }
    function updateAlertCounts() {
      document.querySelectorAll(".smart-briefing").forEach(function (section) {
        const visibleAlerts = section.querySelectorAll("[data-smart-alert]:not([hidden])").length;
        section.querySelectorAll(".alert-count").forEach(function (count) {
          const iconElement = count.querySelector(".ui-icon");
          count.textContent = "";
          if (iconElement) count.append(iconElement);
          count.append(document.createTextNode(visibleAlerts + " Queued"));
        });
        const description = section.querySelector("[data-alert-count-copy]");
        if (description) {
          const noun = visibleAlerts === 1 ? "signal" : "signals";
          description.textContent = visibleAlerts + " queued credit " + noun + ".";
        }
        if (visibleAlerts === 0) section.hidden = true;
      });
    }
    function hideArchivedAlert(id) {
      document.querySelectorAll("[data-smart-alert]").forEach(function (element) {
        if (element.dataset.alertId !== id) return;
        element.hidden = true;
      });
      updateAlertCounts();
    }
    const archived = new Set(archivedAlerts());
    archived.forEach(persistArchivedAlert);
    alertElements.forEach(function (element) {
      if (archived.has(element.dataset.alertId)) element.hidden = true;
    });
    updateAlertCounts();
    const queue = alertElements.map(function (element) {
      return {
        id: element.dataset.alertId,
        title: element.dataset.alertTitle,
        body: element.dataset.alertBody,
        href: element.dataset.alertHref,
        label: element.dataset.alertLabel || "Open",
        target: element.dataset.alertTarget,
        type: element.dataset.alertType,
        debtId: element.dataset.alertDebtId,
        amountCents: element.dataset.alertAmountCents,
      };
    }).filter(function (alert) {
      return alert.id && !archived.has(alert.id);
    }).slice(0, 4);

    const toast = document.createElement("aside");
    toast.className = "smart-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);

    const toastDurationMs = 18000;
    const toastQueueDelayMs = 45000;

    function showAlert(index) {
      const alert = queue[index];
      if (!alert) return;
      toast.innerHTML = "";
      toast.style.removeProperty("--toast-duration");
      toast.classList.remove("counting");
      const title = document.createElement("strong");
      title.textContent = alert.title;
      const body = document.createElement("small");
      body.textContent = alert.body;
      const countdown = document.createElement("span");
      countdown.className = "smart-toast-countdown";
      countdown.setAttribute("aria-label", "Notification closes soon");
      countdown.textContent = Math.ceil(toastDurationMs / 1000) + "s";
      const actions = document.createElement("div");
      actions.className = "smart-toast-actions";
      const dismiss = document.createElement("button");
      dismiss.className = "mini-button";
      dismiss.type = "button";
      dismiss.append(icon("close"), document.createTextNode("Dismiss"));
      const link = document.createElement("a");
      link.className = "mini-button";
      link.href = alert.href || "#";
      if (alert.target) link.dataset.alertTarget = alert.target;
      if (alert.type) link.dataset.alertType = alert.type;
      if (alert.debtId) link.dataset.alertDebtId = alert.debtId;
      if (alert.amountCents) link.dataset.alertAmountCents = alert.amountCents;
      link.dataset.alertTitle = alert.title;
      link.append(icon("payment"), document.createTextNode(alert.label));
      link.addEventListener("click", function (event) {
        openAlertAction(link, event);
      });
      actions.append(dismiss, link);
      toast.append(countdown, title, body, actions);
      let remainingSeconds = Math.ceil(toastDurationMs / 1000);
      const countdownTimer = window.setInterval(function () {
        remainingSeconds -= 1;
        countdown.textContent = Math.max(0, remainingSeconds) + "s";
      }, 1000);
      let closeTimeout;
      let hasClosed = false;
      window.setTimeout(function () {
        toast.style.setProperty("--toast-duration", toastDurationMs + "ms");
        toast.classList.add("show", "counting");
      }, 80);
      function next() {
        if (hasClosed) return;
        hasClosed = true;
        window.clearInterval(countdownTimer);
        window.clearTimeout(closeTimeout);
        toast.classList.remove("show");
        toast.classList.remove("counting");
        window.setTimeout(function () { showAlert(index + 1); }, toastQueueDelayMs);
      }
      dismiss.addEventListener("click", function () {
        archiveAlert(alert.id);
        hideArchivedAlert(alert.id);
        next();
      }, { once: true });
      closeTimeout = window.setTimeout(next, toastDurationMs);
    }

    if (queue.length) window.setTimeout(function () { showAlert(0); }, autoOpenModal ? 2200 : 1200);
  }

  const confirmElement = document.getElementById("confirmModal");
  const confirmCopy = document.querySelector("[data-confirm-copy]");
  const confirmButton = document.querySelector("[data-confirm-submit]");
  let pendingForm = null;

  if (confirmElement && confirmCopy && confirmButton) {
    document.querySelectorAll("form[data-confirm-message]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        const field = form.querySelector("input[name='confirmed']");
        if (field && field.value === "yes") return;
        event.preventDefault();
        if (!form.checkValidity()) {
          form.reportValidity();
          return;
        }
        pendingForm = form;
        confirmCopy.textContent = form.dataset.confirmMessage;
        // Crimson only for destructive actions; everything else confirms in the primary green.
        confirmButton.classList.toggle("danger-fill", /^(delete|reverse|remove)\b/i.test(form.dataset.confirmMessage || ""));
        showModal(confirmElement, null);
      });
    });
    confirmButton.addEventListener("click", function () {
      if (!pendingForm) return;
      const form = pendingForm;
      const field = form.querySelector("input[name='confirmed']");
      if (field) field.value = "yes";
      pendingForm = null;
      closeModal();
      form.requestSubmit();
    });
  }

  // "Nov 2026 Budget Tracker.xlsx" -> "2026-11". Mirrors monthFromText in spending-import.js.
  function monthFromName(name) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let match = /(?:^|[^a-z])(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])[\s_.,'-]*((?:19|20)\d{2})(?!\d)/i.exec(name);
    if (match) return match[2] + "-" + String(months.indexOf(match[1].slice(0, 3).toLowerCase()) + 1).padStart(2, "0");
    match = /(?:^|\D)((?:19|20)\d{2})[-_. ](0[1-9]|1[0-2])(?!\d)/.exec(name);
    return match ? match[1] + "-" + match[2] : null;
  }

  // Spreadsheet import: show the chosen file, highlight while dragging, keep the import count in step.
  document.querySelectorAll("[data-file-input]").forEach(function (input) {
    const zone = input.closest(".dropzone");
    const label = zone ? zone.querySelector("[data-file-name]") : null;
    const original = label ? label.textContent : "";
    const form = input.closest("form");
    const monthField = form ? form.querySelector("[data-assume-month]") : null;
    input.addEventListener("change", function () {
      const file = input.files && input.files[0];
      if (label) label.textContent = file ? file.name : original;
      const named = file ? monthFromName(file.name) : null;
      if (monthField && named) monthField.value = named;
      if (zone) zone.classList.toggle("has-file", Boolean(file));
    });
    if (!zone) return;
    ["dragenter", "dragover"].forEach(function (type) {
      zone.addEventListener(type, function () { zone.classList.add("is-dragging"); });
    });
    ["dragleave", "drop"].forEach(function (type) {
      zone.addEventListener(type, function () { zone.classList.remove("is-dragging"); });
    });
  });
  document.querySelectorAll("[data-import-toggle]").forEach(function (toggle) {
    const button = document.querySelector("[data-import-submit]");
    const label = button ? button.querySelector("[data-import-label]") : null;
    if (!button || !label) return;
    function update() {
      const count = Number(button.dataset.ready || 0) + (toggle.checked ? Number(button.dataset.possible || 0) : 0);
      label.textContent = count ? "Import " + count + (count === 1 ? " expense" : " expenses") : "Nothing new to import";
      button.disabled = count === 0;
    }
    toggle.addEventListener("change", update);
    update();
  });

  // Import review: highlight edited cells and keep the "Ready to import" total current.
  const readyTotal = document.querySelector("[data-ready-total]");
  const readyMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  document.querySelectorAll("[data-import-row] [data-original]").forEach(function (input) {
    input.addEventListener("input", function () {
      input.classList.toggle("is-edited", input.value !== input.dataset.original);
      const line = input.closest("[data-import-row]");
      if (line && input.checkValidity()) {
        const stillInvalid = Array.from(line.querySelectorAll("input")).some(function (field) { return !field.checkValidity(); });
        if (!stillInvalid) line.classList.remove("is-invalid");
      }
      if (readyTotal && input.hasAttribute("data-ready-amount")) {
        const total = Array.from(document.querySelectorAll("[data-ready-amount]")).reduce(function (sum, field) {
          const cents = Math.round(Number(field.value) * 100);
          return sum + (Number.isFinite(cents) && cents > 0 ? cents : 0);
        }, 0);
        readyTotal.textContent = readyMoney.format(total / 100);
      }
    });
  });

  // Tabs (FAQ): roving tabindex, arrow/Home/End keys, and #panel-id deep links.
  document.querySelectorAll("[data-tabs]").forEach(function (container) {
    const tabs = Array.from(container.querySelectorAll("[role='tab']"));
    if (!tabs.length) return;
    function select(tab, focus) {
      tabs.forEach(function (candidate) {
        const selected = candidate === tab;
        candidate.setAttribute("aria-selected", String(selected));
        candidate.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(candidate.getAttribute("aria-controls"));
        if (panel) panel.hidden = !selected;
      });
      if (focus) tab.focus();
    }
    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        select(tab, false);
        window.history.replaceState(null, "", "#" + tab.getAttribute("aria-controls"));
      });
      tab.addEventListener("keydown", function (event) {
        const keys = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: tabs.length - 1 };
        if (!(event.key in keys)) return;
        event.preventDefault();
        const next = tabs[(keys[event.key] + tabs.length) % tabs.length];
        select(next, true);
        window.history.replaceState(null, "", "#" + next.getAttribute("aria-controls"));
      });
    });
    const fromHash = tabs.find(function (tab) { return "#" + tab.getAttribute("aria-controls") === window.location.hash; });
    select(fromHash || tabs.find(function (tab) { return tab.getAttribute("aria-selected") === "true"; }) || tabs[0], false);
    // In-page links such as href="#faq-cashflow" switch tabs too.
    window.addEventListener("hashchange", function () {
      const target = tabs.find(function (tab) { return "#" + tab.getAttribute("aria-controls") === window.location.hash; });
      if (!target) return;
      select(target, false);
      container.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    });
  });
}());
