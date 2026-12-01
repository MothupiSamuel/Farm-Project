/*
 * FarmHub dashboard API integration
 * Configure the API URLs in API_CONFIG below. No farm, weather, task, alert,
 * news, or user records are embedded in this file.
 *
 * Expected example response shapes are documented in README_API.md.
 */
const API_CONFIG = {
  // Set to your API server, e.g. "https://api.example.com".
  // Leave empty when the site is served by the same backend origin.
  baseUrl: "",
  endpoints: {
    farms: "/api/farms",
    profile: "/api/profile",
    news: "/api/news?audience=farmers",
    dashboard: farmId => `/api/farms/${encodeURIComponent(farmId)}/dashboard`,
    tasks: farmId => `/api/farms/${encodeURIComponent(farmId)}/tasks`,
    weather: farmId => `/api/farms/${encodeURIComponent(farmId)}/weather/current`,
    alerts: farmId => `/api/farms/${encodeURIComponent(farmId)}/alerts`
  },
  // Add authentication headers here if your APIs require a token.
  headers: { "Accept": "application/json" }
};

document.addEventListener("DOMContentLoaded", () => {
  const $ = id => document.getElementById(id);
  const farmSelect = $("farmSelect");
  const farmName = $("farmName");
  const toast = $("toast");
  const profileButton = $("profileButton");
  const profileMenu = $("profileMenu");
  const sidebar = $("sidebar");
  let currentFarmId = null;
  let toastTimer;

  if (window.lucide) window.lucide.createIcons();
  $("todayDate").textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "short", day: "numeric", month: "short", year: "numeric"
  }).format(new Date());

  function apiUrl(path) {
    return `${API_CONFIG.baseUrl.replace(/\/$/, "")}${path}`;
  }

  async function apiGet(path, signal) {
    const response = await fetch(apiUrl(path), {
      method: "GET",
      headers: API_CONFIG.headers,
      credentials: "include",
      signal
    });
    if (!response.ok) throw new Error(`Request failed (${response.status}) for ${path}`);
    return response.json();
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
  }

  function safeText(value, fallback = "Not available") {
    return value === null || value === undefined || value === "" ? fallback : String(value);
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function normalizeList(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && Array.isArray(payload.data)) return payload.data;
    if (payload && Array.isArray(payload.items)) return payload.items;
    if (payload && Array.isArray(payload.results)) return payload.results;
    return [];
  }

  function setSectionState(element, message, state = "empty") {
    element.innerHTML = `<li class="empty-state ${state}">${escapeHtml(message)}</li>`;
  }

  async function loadProfile() {
    try {
      const profile = await apiGet(API_CONFIG.endpoints.profile);
      const name = profile.fullName || profile.name || [profile.firstName, profile.lastName].filter(Boolean).join(" ") || "";
      $("profileName").textContent = safeText(name, "Your profile");
      $("profileRole").textContent = safeText(profile.role, "Farmer");
      $("profileAvatar").textContent = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "U";
      $("welcomeHeading").textContent = name ? `Welcome back, ${name.split(/\s+/)[0]}` : "Welcome to your farm";
    } catch (error) {
      $("profileName").textContent = "Profile unavailable";
      $("profileRole").textContent = "Connect profile API";
      $("profileAvatar").textContent = "—";
      $("welcomeHeading").textContent = "Welcome to your farm";
      console.warn("Profile API:", error.message);
    }
  }

  async function loadFarms() {
    if (farmSelect) farmSelect.disabled = true;
    if (farmName) farmName.textContent = "Loading farms…";
    try {
      const payload = await apiGet(API_CONFIG.endpoints.farms);
      const farms = normalizeList(payload);
      if (!farms.length) {
        if (farmSelect) {
          farmSelect.replaceChildren(new Option("No farms available", ""));
          farmSelect.disabled = true;
        }
        if (farmName) farmName.textContent = "No farms available";
        setDashboardStatus("No farms were returned by the farms API.");
        return;
      }
      farms.forEach(farm => {
        if (farm.id === undefined || farm.id === null || !farm.name) return;
        if (farmSelect) farmSelect.add(new Option(farm.name, farm.id));
      });
      const validFarms = farms.filter(farm => farm.id !== undefined && farm.id !== null && farm.name);
      if (!validFarms.length) {
        if (farmSelect) {
          farmSelect.replaceChildren(new Option("No valid farms returned", ""));
          farmSelect.disabled = true;
        }
        if (farmName) farmName.textContent = "No farms available";
        return;
      }
      const preferredId = payload.selectedFarmId || payload.currentFarmId || validFarms.find(f => f.isCurrent)?.id || validFarms[0].id;
      currentFarmId = String(preferredId);
      if (farmSelect) {
        if (!farmSelect.options.length) validFarms.forEach(farm => farmSelect.add(new Option(farm.name, farm.id)));
        if ([...farmSelect.options].some(option => option.value === String(preferredId))) farmSelect.value = String(preferredId);
        farmSelect.disabled = false;
        currentFarmId = farmSelect.value;
      }
      if (farmName) farmName.textContent = validFarms.find(farm => String(farm.id) === String(currentFarmId))?.name || "Current farm";
      await loadFarmSections(currentFarmId);
    } catch (error) {
      if (farmName) farmName.textContent = "Farms unavailable";
      if (farmSelect) farmSelect.replaceChildren(new Option("Unable to load farms", ""));
      renderFarmError(error);
      setDashboardStatus("Could not connect to the farms API. Check API_CONFIG and your server.");
      console.error("Farms API:", error);
    }
  }

  async function loadFarmSections(farmId) {
    if (!farmId) return;
    setDashboardStatus("Loading current farm data…");
    const requests = [
      loadNews(),
      loadTasks(farmId),
      loadWeather(farmId),
      loadAlerts(farmId)
    ];
    await Promise.allSettled(requests);
    setDashboardStatus("Dashboard data loaded from connected services where available.");
  }

  async function loadNews() {
    const panel = $("newsPanel");
    panel.innerHTML = '<div class="section-loading">Loading farmer news…</div>';
    try {
      const payload = await apiGet(API_CONFIG.endpoints.news);
      const items = normalizeList(payload);
      if (!items.length) {
        panel.innerHTML = '<div class="section-empty">No farmer news is available right now.</div>';
        return;
      }
      const [featured, ...others] = items;
      const imageFor = item => item.imageUrl || item.image || item.thumbnailUrl || "";
      const dateFor = item => item.publishedAt || item.date || item.createdAt;
      const imageMarkup = (item, cls, alt) => imageFor(item)
        ? `<img class="${cls}" src="${escapeHtml(imageFor(item))}" alt="${escapeHtml(alt || item.title || "Farmer news")}" loading="lazy">`
        : `<div class="${cls} image-placeholder" aria-hidden="true"><i data-lucide="sprout"></i></div>`;
      panel.innerHTML = `
        ${imageMarkup(featured, "news-hero", featured.title)}
        <div class="feature-news">
          <span class="gold-pill">${escapeHtml(featured.category || "FARMER NEWS")}</span>
          <h2 id="newsHeading">${escapeHtml(safeText(featured.title, "Untitled news item"))}</h2>
          <p>${escapeHtml(safeText(featured.summary || featured.description, "No summary provided."))}</p>
          <a href="${escapeHtml(featured.url || "news.html")}" class="text-link">Read more <i data-lucide="arrow-right"></i></a>
        </div>
        <div class="news-list">
          ${others.slice(0, 3).map(item => `<a href="${escapeHtml(item.url || "news.html")}" class="news-item">
            ${imageMarkup(item, "", item.title)}
            <span><strong>${escapeHtml(safeText(item.title, "Untitled news item"))}</strong><small>${escapeHtml(formatDate(dateFor(item)))}</small></span>
          </a>`).join("")}
        </div>`;
      if (window.lucide) window.lucide.createIcons();
    } catch (error) {
      panel.innerHTML = '<div class="section-error">Farmer news could not be loaded. Please try again later.</div>';
      console.warn("News API:", error.message);
    }
  }

  async function loadTasks(farmId) {
    const list = $("taskList");
    try {
      const payload = await apiGet(API_CONFIG.endpoints.tasks(farmId));
      const tasks = normalizeList(payload);
      const done = tasks.filter(task => task.completed === true || task.status === "completed" || task.isCompleted === true).length;
      $("tasksDone").textContent = done;
      $("tasksTotal").textContent = tasks.length;
      $("tasksCaption").textContent = tasks.length ? "tasks completed today" : "No tasks assigned";
      $("taskProgress").style.width = `${tasks.length ? done / tasks.length * 100 : 0}%`;
      if (!tasks.length) {
        setSectionState(list, "No tasks have been assigned for this farm.");
        return;
      }
      list.innerHTML = tasks.map(task => {
        const completed = task.completed === true || task.status === "completed" || task.isCompleted === true;
        return `<li>
          <label>
            <input type="checkbox" data-task-id="${escapeHtml(task.id ?? "")}" ${completed ? "checked" : ""} aria-label="Mark ${escapeHtml(task.title || task.name || "task")} complete">
            <span class="custom-check"></span>
            <span class="task-name">${escapeHtml(safeText(task.title || task.name, "Untitled task"))}</span>
          </label>
          <time>${escapeHtml(formatTime(task.dueTime || task.time || task.dueAt))}</time>
        </li>`;
      }).join("");
      list.querySelectorAll("input[type=checkbox]").forEach(input => {
        input.addEventListener("change", async () => {
          const task = tasks.find(item => String(item.id ?? "") === input.dataset.taskId);
          if (!task || !task.id) {
            showToast("A task ID is required to save task changes.");
            input.checked = !input.checked;
            return;
          }
          try {
            const response = await fetch(apiUrl(`${API_CONFIG.endpoints.tasks(farmId)}/${encodeURIComponent(task.id)}`), {
              method: "PATCH",
              headers: { ...API_CONFIG.headers, "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ completed: input.checked })
            });
            if (!response.ok) throw new Error(`Request failed (${response.status})`);
            task.completed = input.checked;
            task.isCompleted = input.checked;
            const newDone = list.querySelectorAll("input:checked").length;
            $("tasksDone").textContent = newDone;
            $("taskProgress").style.width = `${tasks.length ? newDone / tasks.length * 100 : 0}%`;
            showToast("Task updated.");
          } catch (error) {
            input.checked = !input.checked;
            showToast("Could not save this task. Check your task API.");
          }
        });
      });
    } catch (error) {
      $("tasksDone").textContent = "—";
      $("tasksTotal").textContent = "—";
      $("tasksCaption").textContent = "Task data unavailable";
      $("taskProgress").style.width = "0%";
      setSectionState(list, "Tasks could not be loaded.", "error");
      console.warn("Tasks API:", error.message);
    }
  }

  async function loadWeather(farmId) {
    const container = $("weatherContent");
    try {
      const weather = await apiGet(API_CONFIG.endpoints.weather(farmId));
      const current = weather.current || weather;
      const temperature = current.temperatureC ?? current.temperature ?? current.temp;
      const high = weather.highC ?? weather.high ?? current.high;
      const low = weather.lowC ?? weather.low ?? current.low;
      const rain = current.rainChance ?? current.precipitationProbability;
      const wind = current.windKph ?? current.windSpeedKph ?? current.windSpeed;
      const humidity = current.humidity;
      const advisory = weather.advisory || weather.recommendation;
      container.innerHTML = `
        <div class="weather-main"><div><div class="temperature">${escapeHtml(temperature == null ? "—" : `${temperature}°C`)}</div><p>${escapeHtml(safeText(current.condition || current.description, "Conditions unavailable"))}</p></div>
          <div class="high-low"><span>High <b>${escapeHtml(high == null ? "—" : `${high}°C`)}</b></span><span>Low <b>${escapeHtml(low == null ? "—" : `${low}°C`)}</b></span></div></div>
        <div class="weather-stats">
          <div><span class="stat-icon"><i data-lucide="droplet"></i></span><small>Rain chance</small><strong>${escapeHtml(rain == null ? "—" : `${rain}%`)}</strong></div>
          <div><span class="stat-icon"><i data-lucide="wind"></i></span><small>Wind</small><strong>${escapeHtml(wind == null ? "—" : `${wind} km/h`)}</strong></div>
          <div><span class="stat-icon"><i data-lucide="droplets"></i></span><small>Humidity</small><strong>${escapeHtml(humidity == null ? "—" : `${humidity}%`)}</strong></div>
        </div>
        <div class="weather-advisory"><i data-lucide="sun"></i><div><strong>Weather advisory</strong><p>${escapeHtml(safeText(advisory, "No weather advisory is available."))}</p></div></div>
        <a class="text-link forecast-link" href="weather.html">View forecast <i data-lucide="arrow-right"></i></a>`;
      if (window.lucide) window.lucide.createIcons();
    } catch (error) {
      container.innerHTML = '<div class="section-error">Weather data could not be loaded for this farm.</div>';
      console.warn("Weather API:", error.message);
    }
  }

  async function loadAlerts(farmId) {
    const container = $("alertsContent");
    try {
      const payload = await apiGet(API_CONFIG.endpoints.alerts(farmId));
      const alerts = normalizeList(payload);
      const unread = alerts.filter(alert => alert.read === false || alert.isRead === false || alert.status === "new").length;
      if (!alerts.length) {
        container.innerHTML = '<div class="section-empty">No active alerts for this farm.</div>';
        return;
      }
      container.innerHTML = `<div class="alert-count"><strong>${alerts.length}</strong><span>${unread} unread alert${unread === 1 ? "" : "s"}</span></div>
        ${alerts.slice(0, 4).map(alert => {
          const level = String(alert.severity || alert.level || "info").toLowerCase();
          const typeClass = level === "critical" || level === "high" || level === "danger" ? "danger" : "warning";
          const icon = typeClass === "danger" ? "alert-triangle" : "info";
          return `<div class="alert-item"><span class="alert-symbol ${typeClass}"><i data-lucide="${icon}"></i></span>
            <div><strong>${escapeHtml(safeText(alert.title, "Farm alert"))}</strong>
            <p>${escapeHtml(safeText(alert.message || alert.description, "No details provided."))}</p>
            <small>${escapeHtml(formatRelative(alert.createdAt || alert.timestamp || alert.date))}</small></div></div>`;
        }).join("")}`;
      if (window.lucide) window.lucide.createIcons();
    } catch (error) {
      container.innerHTML = '<div class="section-error">Farm alerts could not be loaded.</div>';
      console.warn("Alerts API:", error.message);
    }
  }

  function formatDate(value) {
    if (!value) return "Date unavailable";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(date);
  }
  function formatTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (!Number.isNaN(date.getTime()) && String(value).includes("T")) {
      return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
    }
    return String(value);
  }
  function formatRelative(value) {
    if (!value) return "Time unavailable";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
    if (minutes < 60) return `${minutes} min${minutes === 1 ? "" : "s"} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
    return formatDate(value);
  }

  function renderFarmError(error) {
    $("newsPanel").innerHTML = '<div class="section-error">Farm news is unavailable until the API is connected.</div>';
    $("taskList").innerHTML = '<li class="empty-state error">Farm tasks are unavailable until the API is connected.</li>';
    $("weatherContent").innerHTML = '<div class="section-error">Weather is unavailable until the API is connected.</div>';
    $("alertsContent").innerHTML = '<div class="section-error">Alerts are unavailable until the API is connected.</div>';
    $("tasksDone").textContent = "—";
    $("tasksTotal").textContent = "—";
    $("tasksCaption").textContent = "Task data unavailable";
    console.warn("Dashboard data:", error.message);
  }
  function setDashboardStatus(message) { $("dashboardStatus").textContent = message; }

  farmSelect.addEventListener("change", async () => {
    currentFarmId = farmSelect.value;
    farmName.textContent = farmSelect.selectedOptions[0]?.textContent || "Select a farm";
    await loadFarmSections(currentFarmId);
  });
  profileButton.addEventListener("click", () => {
    const open = profileMenu.classList.toggle("open");
    profileButton.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("click", event => {
    if (!profileButton.contains(event.target) && !profileMenu.contains(event.target)) {
      profileMenu.classList.remove("open");
      profileButton.setAttribute("aria-expanded", "false");
    }
  });
  $("mobileMenu").addEventListener("click", () => sidebar.classList.toggle("open"));
  window.addEventListener("online", () => {
    $("connectionTitle").textContent = "Online";
    $("connectionText").textContent = "Connection available";
  });
  window.addEventListener("offline", () => {
    $("connectionTitle").textContent = "Offline Mode";
    $("connectionText").textContent = "Limited features available";
  });
  $("connectionTitle").textContent = navigator.onLine ? "Online" : "Offline Mode";
  $("connectionText").textContent = navigator.onLine ? "Connection available" : "Limited features available";

  loadProfile();
  loadFarms();
});