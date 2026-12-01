/* Vuna authentication interactions.
   Demo only: connect the submit handlers to your real authentication API
   before using this page with real accounts.
*/

document.addEventListener("DOMContentLoaded", () => {
  const loginForm = document.querySelector("#login");
  const signupForm = document.querySelector("#signup");
  const loginPanel = document.querySelector("#loginForm");
  const signupPanel = document.querySelector("#signupForm");
  const tabs = document.querySelectorAll("[data-auth]");
  const toast = document.querySelector("#authToast");
  const password = document.querySelector("#signupPassword");
  const strengthBar = document.querySelector("#strengthBar");
  const strengthText = document.querySelector("#strengthText");

  let toastTimer;

  function showMessage(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("show"), 4500);
  }

  function showPanel(panelName) {
    const showLogin = panelName === "login";
    loginPanel?.classList.toggle("hidden", !showLogin);
    signupPanel?.classList.toggle("hidden", showLogin);

    tabs.forEach((tab) => {
      const active = tab.dataset.auth === panelName;
      tab.classList.toggle("active", active);
      if (tab.getAttribute("role") === "tab") {
        tab.setAttribute("aria-selected", String(active));
      }
    });

    if (toast) {
      toast.textContent = "";
      toast.classList.remove("show");
    }
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => showPanel(tab.dataset.auth));
  });

  document.querySelectorAll(".show-password").forEach((button) => {
    button.addEventListener("click", () => {
      const field = document.getElementById(button.dataset.target);
      if (!field) return;

      const reveal = field.type === "password";
      field.type = reveal ? "text" : "password";
      button.textContent = reveal ? "Hide" : "Show";
      button.setAttribute("aria-label", `${reveal ? "Hide" : "Show"} password`);
    });
  });

  function clearErrors(form) {
    form.querySelectorAll(".field-error").forEach((error) => {
      error.textContent = "";
    });
    form.querySelectorAll(".input-invalid").forEach((field) => {
      field.classList.remove("input-invalid");
      field.removeAttribute("aria-invalid");
    });
  }

  function setError(field, message) {
    if (!field) return;

    field.classList.add("input-invalid");
    field.setAttribute("aria-invalid", "true");

    const label = field.closest("label");
    const error = label?.querySelector(".field-error");
    if (error) error.textContent = message;
  }

  function validEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  function validateForm(form, mode) {
    clearErrors(form);
    let valid = true;

    form.querySelectorAll("[required]").forEach((field) => {
      if (field.type === "checkbox") {
        if (!field.checked) {
          const label = field.closest("label");
          const error = label?.querySelector(".field-error");
          if (error) error.textContent = "Please accept this requirement.";
          valid = false;
        }
        return;
      }

      if (!field.value.trim()) {
        setError(field, "This field is required.");
        valid = false;
        return;
      }

      if (field.type === "email" && !validEmail(field.value.trim())) {
        setError(field, "Enter a valid email address.");
        valid = false;
      }

      if (field.type === "password" && field.value.length < 8) {
        setError(field, "Use at least 8 characters.");
        valid = false;
      }
    });

    if (mode === "signup") {
      const phone = document.querySelector("#phone");
      if (phone && phone.value.trim()) {
        const digits = phone.value.replace(/\D/g, "");
        if (digits.length < 9 || digits.length > 11) {
          setError(phone, "Enter a valid South African mobile number.");
          valid = false;
        }
      }
    }

    const firstInvalid = form.querySelector(".input-invalid");
    firstInvalid?.focus();
    return valid;
  }

  function passwordScore(value) {
    let score = 0;
    if (value.length >= 8) score++;
    if (value.length >= 12) score++;
    if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
    if (/\d/.test(value)) score++;
    if (/[^A-Za-z0-9]/.test(value)) score++;
    return score;
  }

  function updatePasswordStrength() {
    if (!password || !strengthBar || !strengthText) return;

    const value = password.value;
    const score = value ? passwordScore(value) : 0;
    let level = "";
    let message = "Use at least 8 characters.";

    if (value.length > 0 && score <= 2) {
      level = "fair";
      message = "Password strength: fair";
    } else if (score <= 3 && value.length > 0) {
      level = "good";
      message = "Password strength: good";
    } else if (score >= 4) {
      level = "strong";
      message = "Password strength: strong";
    }

    strengthBar.style.width = `${Math.min(score / 5, 1) * 100}%`;
    if (level) strengthBar.dataset.level = level;
    else delete strengthBar.dataset.level;
    strengthText.textContent = message;
  }

  password?.addEventListener("input", updatePasswordStrength);

  loginForm?.addEventListener("submit", (event) => {
    event.preventDefault();

    if (!validateForm(loginForm, "login")) {
      showMessage("Please check the highlighted fields.");
      return;
    }
      document.location.href = 'dashboard.html';
    showMessage("Form looks good. Connect your sign-in service to log in.");
  });

  signupForm?.addEventListener("submit", (event) => {
    event.preventDefault();

    if (!validateForm(signupForm, "signup")) {
      showMessage("Please check the highlighted fields.");
      return;
    }

    showMessage("Details look good. Connect your registration service to create an account.");

  });

  document.querySelector("#forgotLink")?.addEventListener("click", (event) => {
    event.preventDefault();
    const email = document.querySelector("#loginEmail")?.value.trim();

    if (email && validEmail(email)) {
      showMessage("Password reset needs to be connected to your email service.");
    } else {
      showMessage("Enter your email address first, then select Forgot password.");
      document.querySelector("#loginEmail")?.focus();
    }
  });

  document.querySelector("#helpLink")?.addEventListener("click", (event) => {
    event.preventDefault();
    showMessage("Help support has not been connected yet.");
  });

  document.querySelectorAll(".terms-link").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      showMessage("Add your Terms of Use and Privacy Policy pages here.");
    });
  });

  // Clear a field's error as the user corrects it.
  document.querySelectorAll("#login input, #signup input, #signup select").forEach((field) => {
    const eventName = field.type === "checkbox" || field.tagName === "SELECT" ? "change" : "input";
    field.addEventListener(eventName, () => {
      field.classList.remove("input-invalid");
      field.removeAttribute("aria-invalid");

      const error = field.closest("label")?.querySelector(".field-error");
      if (error) error.textContent = "";
    });
  });
});
