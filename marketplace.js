/*
 * FarmHub marketplace: farmers buy and sell from each other, and find nearby stores.
 *
 * Shared listings need a backend. Set API_CONFIG.baseUrl (leave empty for the same origin).
 * Until the service answers, posts are kept on this device and sent automatically later.
 * No listing records are embedded in this file.
 *
 *   GET    {listings}?lat=&lng=   -> [{ id, type: "sell"|"buy", title, category, price, unit, qty,
 *                                      town, lat, lng, phone, desc, createdAt, isMine }]
 *   POST   {listings}             -> created listing (same shape)
 *   DELETE {listings}/{id}
 *   GET    {stores}               -> [{ id, name, kind, town, phone, hours, lat, lng }]
 *   POST   {stores}               -> created store
 */
const API_CONFIG = {
  baseUrl: "",
  endpoints: {
    listings: "/api/marketplace/listings",
    stores: "/api/marketplace/stores"
  },
  headers: { "Accept": "application/json" }
};

(function () {
  'use strict';

  var KEY = 'farmhub_market_v2';
  var PROFILE_KEY = 'farmhub_profile_v1';

  var CATS = [
    { id: 'produce',   label: 'Produce',                  icon: 'wheat' },
    { id: 'livestock', label: 'Livestock',                icon: 'beef' },
    { id: 'seeds',     label: 'Seeds and seedlings',      icon: 'sprout' },
    { id: 'chemicals', label: 'Fertiliser and chemicals', icon: 'flask-conical' },
    { id: 'feed',      label: 'Animal feed',              icon: 'package' },
    { id: 'equipment', label: 'Equipment and tools',      icon: 'tractor' },
    { id: 'irrigation',label: 'Irrigation and water',     icon: 'droplets' },
    { id: 'land',      label: 'Land and rentals',         icon: 'map' },
    { id: 'services',  label: 'Services and transport',   icon: 'truck' },
    { id: 'other',     label: 'Other',                    icon: 'tag' }
  ];
  var STORE_KINDS = [
    { id: 'Seeds and fertiliser', term: 'agricultural seed and fertiliser store', icon: 'sprout' },
    { id: 'Animal feed',          term: 'animal feed store',                      icon: 'package' },
    { id: 'Tools and equipment',  term: 'farm equipment and tools',               icon: 'tractor' },
    { id: 'Irrigation',           term: 'irrigation supplies',                    icon: 'droplets' },
    { id: 'Veterinary',           term: 'veterinary clinic',                      icon: 'stethoscope' },
    { id: 'Produce buyers',       term: 'fresh produce market',                   icon: 'wheat' },
    { id: 'Co-op / agri supply',  term: 'agricultural cooperative',               icon: 'store' },
    { id: 'Hardware',             term: 'hardware store',                         icon: 'hammer' }
  ];

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var catOf = function (id) { for (var i = 0; i < CATS.length; i++) if (CATS[i].id === id) return CATS[i]; return CATS[CATS.length - 1]; };

  /* ---------- state ---------- */
  var data = readLocal();                       // device-only: pending posts, local stores, saved location
  var remote = { listings: [], stores: [], ok: false };
  var loc = data.loc || profileLocation();
  var ui = { type: 'all', cat: 'all', sort: 'near', q: '', postType: 'sell' };

  function readLocal() {
    try { var d = JSON.parse(localStorage.getItem(KEY)); if (d && d.mine) return d; } catch (e) {}
    return { mine: [], stores: [], loc: null };
  }
  function saveLocal() { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {} }

  function profile() { try { return JSON.parse(localStorage.getItem(PROFILE_KEY)) || {}; } catch (e) { return {}; } }
  function profileLocation() {
    var farms = profile().farms || [];
    for (var i = 0; i < farms.length; i++) {
      var la = parseFloat(farms[i].lat), ln = parseFloat(farms[i].lng);
      if (!isNaN(la) && !isNaN(ln)) return { lat: la, lng: ln, label: farms[i].municipality || farms[i].farmName || 'My farm' };
    }
    return null;
  }

  /* ---------- API ---------- */
  function api(path, opts) {
    var o = Object.assign({ credentials: 'include' }, opts || {});
    o.headers = Object.assign({}, API_CONFIG.headers, o.headers || {});
    return fetch(API_CONFIG.baseUrl.replace(/\/$/, '') + path, o).then(function (r) {
      if (!r.ok) throw new Error('Request failed (' + r.status + ')');
      return r.status === 204 ? null : r.json();
    });
  }
  function asList(p) {
    if (Array.isArray(p)) return p;
    if (p && Array.isArray(p.data)) return p.data;
    if (p && Array.isArray(p.items)) return p.items;
    if (p && Array.isArray(p.results)) return p.results;
    return [];
  }
  function postJson(path, body) {
    return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  function loadRemote() {
    var q = loc ? '?lat=' + loc.lat + '&lng=' + loc.lng : '';
    var a = api(API_CONFIG.endpoints.listings + q).then(function (p) {
      remote.listings = asList(p).map(function (l) { l.t = Date.parse(l.createdAt) || 0; return l; });
      remote.ok = true;
    }).catch(function () { remote.ok = false; });
    var b = api(API_CONFIG.endpoints.stores).then(function (p) { remote.stores = asList(p); }).catch(function () { remote.stores = []; });
    return Promise.all([a, b]).then(function () { $('#apiNote').hidden = remote.ok; renderAll(); return syncPending(); });
  }

  function syncPending() {
    if (!remote.ok || !data.mine.length) return Promise.resolve();
    var queue = data.mine.slice();
    return queue.reduce(function (chain, item) {
      return chain.then(function () {
        var body = Object.assign({}, item); delete body.pending; delete body.id; delete body.own;
        return postJson(API_CONFIG.endpoints.listings, body).then(function () {
          data.mine = data.mine.filter(function (m) { return m.id !== item.id; });
        }).catch(function () {});
      });
    }, Promise.resolve()).then(function () {
      saveLocal();
      if (data.mine.length < queue.length) { toast('Your saved posts are now live'); return loadRemote(); }
    });
  }

  /* ---------- helpers ---------- */
  function km(a, b) {
    var R = 6371, r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function dist(item) {
    var la = parseFloat(item.lat), ln = parseFloat(item.lng);
    if (!loc || isNaN(la) || isNaN(ln)) return null;
    return km(loc, { lat: la, lng: ln });
  }
  function distText(d) { return d == null ? '' : d < 1 ? 'Under 1 km away' : Math.round(d) + ' km away'; }
  function money(n) { return 'R' + Number(n).toLocaleString('en-ZA', { maximumFractionDigits: 2 }); }
  function phoneDigits(p) {
    var d = String(p || '').replace(/\D/g, '');
    if (d.charAt(0) === '0') d = '27' + d.slice(1);
    return d;
  }
  function mapsUrl(term) {
    return loc
      ? 'https://www.google.com/maps/search/' + encodeURIComponent(term) + '/@' + loc.lat + ',' + loc.lng + ',12z'
      : 'https://www.google.com/maps/search/' + encodeURIComponent(term + ' near me');
  }

  /* ---------- location ---------- */
  function renderLoc() { $('#locLabel').textContent = loc ? (loc.label || 'My location') : 'Set my location'; }
  function askLocation(done) {
    if (!navigator.geolocation) { toast('Location is not available on this device'); return; }
    toast('Finding your location…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'My location' };
      data.loc = loc; saveLocal(); renderLoc(); renderAll();
      if (remote.ok) loadRemote();
      if (done) done();
    }, function () { toast('Could not get your location'); }, { enableHighAccuracy: true, timeout: 15000 });
  }
  $('#locPill').addEventListener('click', function () { askLocation(); });

  /* ---------- data views ---------- */
  function mineAll() {
    var local = data.mine.map(function (m) { return Object.assign({}, m, { own: 1 }); });
    var served = remote.listings.filter(function (l) { return l.isMine; }).map(function (l) { return Object.assign({}, l, { own: 1 }); });
    return served.concat(local);
  }
  function filtered() {
    var q = ui.q.trim().toLowerCase();
    var others = remote.listings.filter(function (l) { return !l.isMine; });
    var list = others.concat(mineAll()).filter(function (l) {
      if (ui.type !== 'all' && l.type !== ui.type) return false;
      if (ui.cat !== 'all' && l.category !== ui.cat) return false;
      if (q && (l.title + ' ' + (l.desc || '') + ' ' + l.town + ' ' + catOf(l.category).label).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    list.forEach(function (l) { l._d = dist(l); });
    list.sort(function (a, b) {
      if (ui.sort === 'low') return (a.price == null ? 1e12 : a.price) - (b.price == null ? 1e12 : b.price);
      if (ui.sort === 'near' && loc) return (a._d == null ? 1e9 : a._d) - (b._d == null ? 1e9 : b._d);
      return (b.t || 0) - (a.t || 0);
    });
    return list;
  }

  /* ---------- render ---------- */
  function cardHtml(l, mineView) {
    var c = catOf(l.category);
    var d = l._d != null ? l._d : dist(l);
    var hasPrice = l.price != null && l.price !== '';
    var price = hasPrice ? '<p class="price">' + money(l.price) + ' <small>per ' + esc(l.unit) + '</small></p>'
      : '<p class="price"><small>' + (l.type === 'buy' ? 'Offer your price' : 'Ask for price') + '</small></p>';
    var digits = phoneDigits(l.phone);
    var foot;
    if (mineView || (l.own && !digits)) {
      foot = '<button type="button" class="btn btn-danger btn-sm" data-del="' + esc(l.id) + '"><i data-lucide="trash-2"></i>Remove</button>';
    } else if (l.own) {
      foot = '<button type="button" class="btn btn-ghost btn-sm" disabled>Your listing</button>';
    } else if (digits) {
      foot = '<a class="btn btn-primary btn-sm" href="tel:+' + digits + '"><i data-lucide="phone"></i>Call</a>' +
             '<a class="btn btn-ghost btn-sm" href="https://wa.me/' + digits + '" target="_blank" rel="noopener"><i data-lucide="message-circle"></i>WhatsApp</a>';
    } else {
      foot = '<span class="btn btn-ghost btn-sm" aria-disabled="true">No contact number</span>';
    }
    return '<article class="card">' +
      '<div class="card-top"><span class="cat-icon"><i data-lucide="' + c.icon + '"></i></span>' +
      '<div class="badges">' + (l.pending ? '<span class="badge demo">Not posted yet</span>' : '') +
      '<span class="badge' + (l.type === 'buy' ? ' buy' : '') + '">' + (l.type === 'buy' ? 'Wanted' : 'For sale') + '</span></div></div>' +
      '<div class="card-body"><h3>' + esc(l.title) + '</h3>' + price +
      '<ul class="meta">' +
        (l.qty ? '<li><i data-lucide="package"></i>' + esc(l.qty) + '</li>' : '') +
        '<li><i data-lucide="map-pin"></i>' + esc(l.town) + (d != null ? ' · ' + distText(d) : '') + '</li>' +
        '<li><i data-lucide="tag"></i>' + esc(c.label) + '</li></ul>' +
      (l.desc ? '<p class="desc">' + esc(l.desc) + '</p>' : '') + '</div>' +
      '<div class="card-foot">' + foot + '</div></article>';
  }

  function renderBrowse() {
    var list = filtered();
    $('#listings').innerHTML = list.length ? list.map(function (l) { return cardHtml(l, false); }).join('')
      : '<div class="empty"><strong>No listings found</strong>' +
        (ui.q.trim() || ui.cat !== 'all' || ui.type !== 'all' ? 'Try another search, or look for a store below.' : 'Be the first to post something for sale, or ask for what you need.') + '</div>';
    var q = ui.q.trim();
    var hint = $('#storeHint');
    hint.hidden = !q;
    if (q) hint.innerHTML = '<i data-lucide="store"></i><span>Need it now? <a href="' + mapsUrl(q) + '" target="_blank" rel="noopener">Search stores near you for “' + esc(q) + '”</a></span>';
  }

  function renderMine() {
    var mine = mineAll();
    $('#mineCount').textContent = mine.length;
    $('#myListings').innerHTML = mine.length ? mine.map(function (l) { return cardHtml(l, true); }).join('')
      : '<div class="empty"><strong>You have no listings</strong>Tap "Post listing" to sell or ask for something.</div>';
  }

  function renderStores() {
    $('#storeTiles').innerHTML = STORE_KINDS.map(function (k) {
      return '<a class="tile" href="' + mapsUrl(k.term) + '" target="_blank" rel="noopener"><span class="cat-icon"><i data-lucide="' + k.icon + '"></i></span>' + esc(k.id) + '<i data-lucide="external-link"></i></a>';
    }).join('');

    var localIds = {};
    data.stores.forEach(function (s) { localIds[s.id] = 1; });
    var stores = remote.stores.concat(data.stores).map(function (s) { return Object.assign({ _d: dist(s) }, s); });
    stores.sort(function (a, b) { return (a._d == null ? 1e9 : a._d) - (b._d == null ? 1e9 : b._d); });
    $('#storeList').innerHTML = stores.length ? stores.map(function (s) {
      var digits = phoneDigits(s.phone);
      var hasPos = !isNaN(parseFloat(s.lat)) && !isNaN(parseFloat(s.lng));
      var dir = hasPos ? 'https://www.google.com/maps/dir/?api=1&destination=' + s.lat + ',' + s.lng : mapsUrl(s.name + ' ' + s.town);
      return '<div class="store"><div class="store-info"><strong>' + esc(s.name) + '</strong>' +
        '<span>' + esc(s.kind) + ' · ' + esc(s.town) + (s._d != null ? ' · ' + distText(s._d) : '') + '</span>' +
        (s.hours ? '<span>' + esc(s.hours) + '</span>' : '') + '</div>' +
        '<div class="store-actions">' +
        (digits ? '<a class="btn btn-ghost btn-sm" href="tel:+' + digits + '"><i data-lucide="phone"></i>Call</a>' : '') +
        '<a class="btn btn-primary btn-sm" href="' + dir + '" target="_blank" rel="noopener"><i data-lucide="navigation"></i>Directions</a>' +
        (localIds[s.id] ? '<button type="button" class="btn btn-danger btn-sm" data-delstore="' + esc(s.id) + '" aria-label="Remove store"><i data-lucide="trash-2"></i></button>' : '') + '</div></div>';
    }).join('') : '<div class="empty"><strong>No stores added yet</strong>Know a good store? Add it so other farmers can find it.</div>';
  }

  function renderAll() {
    renderBrowse(); renderMine(); renderStores();
    if (window.lucide) window.lucide.createIcons();
  }

  /* ---------- tabs, filters, store search ---------- */
  $$('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      $$('.tab').forEach(function (x) { x.setAttribute('aria-selected', String(x === t)); });
      $$('.tab-panel').forEach(function (p) { p.hidden = p.id !== 'tab-' + t.dataset.tab; });
    });
  });

  $('#cat').innerHTML = '<option value="all">All categories</option>' + CATS.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + '</option>'; }).join('');
  $('#cat').addEventListener('change', function (e) { ui.cat = e.target.value; renderAll(); });
  $('#sort').addEventListener('change', function (e) { ui.sort = e.target.value; renderAll(); });
  var qTimer;
  $('#q').addEventListener('input', function (e) { clearTimeout(qTimer); qTimer = setTimeout(function () { ui.q = e.target.value; renderAll(); }, 150); });
  $$('#typeSeg button').forEach(function (b) {
    b.addEventListener('click', function () {
      ui.type = b.dataset.type;
      $$('#typeSeg button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      renderAll();
    });
  });

  $('#storeSearch').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('#storeQ').value.trim();
    if (!q) { $('#storeQ').focus(); return; }
    window.open(mapsUrl(q), '_blank', 'noopener');
  });

  /* ---------- dialogs ---------- */
  function openDlg(d) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); }
  function closeDlg(d) { if (d.close) d.close(); else d.removeAttribute('open'); }
  $$('[data-close]').forEach(function (b) { b.addEventListener('click', function () { closeDlg(b.closest('dialog')); }); });
  $$('dialog').forEach(function (d) { d.addEventListener('click', function (e) { if (e.target === d) closeDlg(d); }); });

  $('#postForm [name="category"]').innerHTML = CATS.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + '</option>'; }).join('');
  $('#storeForm [name="kind"]').innerHTML = STORE_KINDS.map(function (k) { return '<option>' + esc(k.id) + '</option>'; }).join('');

  $$('#postType button').forEach(function (b) {
    b.addEventListener('click', function () {
      ui.postType = b.dataset.type;
      $$('#postType button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    });
  });

  $('#postBtn').addEventListener('click', function () {
    var f = $('#postForm');
    var p = profile();
    if (!f.phone.value && p.person && p.person.phone) f.phone.value = p.person.phone;
    if (!f.town.value && loc && loc.label && loc.label !== 'My location') f.town.value = loc.label;
    $('#postError').textContent = '';
    openDlg($('#postDialog'));
  });

  function validate(form, errEl) {
    var bad = $$('[required]', form).filter(function (el) { return !el.value.trim(); });
    $$('.invalid', form).forEach(function (el) { el.classList.remove('invalid'); });
    bad.forEach(function (el) { el.classList.add('invalid'); });
    if (bad.length) { errEl.textContent = 'Please fill in the highlighted fields.'; bad[0].focus(); return false; }
    errEl.textContent = '';
    return true;
  }

  $('#postForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    if (!validate(f, $('#postError'))) return;
    var phone = f.phone.value.trim();
    if (!/^[+()\d\s-]{9,16}$/.test(phone)) { f.phone.classList.add('invalid'); $('#postError').textContent = 'Enter a valid phone number.'; return; }
    var item = {
      type: ui.postType, title: f.title.value.trim(), category: f.category.value,
      price: f.price.value === '' ? null : parseFloat(f.price.value), unit: f.unit.value, qty: f.qty.value.trim(),
      town: f.town.value.trim(), phone: phone, desc: f.desc.value.trim(),
      lat: loc ? loc.lat : null, lng: loc ? loc.lng : null
    };
    var done = function (msg) { f.reset(); closeDlg($('#postDialog')); renderAll(); toast(msg); };
    var keepLocal = function () {
      data.mine.unshift(Object.assign({ id: 'm' + Date.now().toString(36), pending: true, t: Date.now() }, item));
      saveLocal(); done('Saved on this device. It will post when the marketplace is reachable.');
    };
    if (!remote.ok || !navigator.onLine) { keepLocal(); return; }
    postJson(API_CONFIG.endpoints.listings, item).then(function (created) {
      var l = Object.assign({}, item, created || {}, { isMine: true });
      l.t = Date.parse(l.createdAt) || Date.now();
      if (l.id == null) l.id = 'r' + Date.now().toString(36);
      remote.listings.unshift(l);
      done('Listing posted');
    }).catch(keepLocal);
  });

  $('#addStoreBtn').addEventListener('click', function () {
    $('#storeError').textContent = '';
    if (!loc) { askLocation(function () { openDlg($('#storeDialog')); }); return; }
    openDlg($('#storeDialog'));
  });
  $('#storeForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    if (!validate(f, $('#storeError'))) return;
    var store = { name: f.name.value.trim(), kind: f.kind.value, town: f.town.value.trim(), phone: f.phone.value.trim(), hours: f.hours.value.trim(), lat: loc ? loc.lat : null, lng: loc ? loc.lng : null };
    var keep = function () {
      data.stores.unshift(Object.assign({ id: 'st' + Date.now().toString(36) }, store));
      saveLocal(); f.reset(); closeDlg($('#storeDialog')); renderAll(); toast('Store added');
    };
    if (!remote.ok || !navigator.onLine) { keep(); return; }
    postJson(API_CONFIG.endpoints.stores, store).then(function (created) {
      remote.stores.unshift(Object.assign({}, store, created || {}));
      f.reset(); closeDlg($('#storeDialog')); renderAll(); toast('Store added');
    }).catch(keep);
  });

  document.addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (del && window.confirm('Remove this listing?')) {
      var id = del.dataset.del;
      if (data.mine.some(function (m) { return m.id === id; })) {
        data.mine = data.mine.filter(function (m) { return m.id !== id; });
        saveLocal(); renderAll(); return;
      }
      api(API_CONFIG.endpoints.listings + '/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
        remote.listings = remote.listings.filter(function (l) { return String(l.id) !== id; });
        renderAll(); toast('Listing removed');
      }).catch(function () { toast('Could not remove the listing. Try again.'); });
      return;
    }
    var ds = e.target.closest('[data-delstore]');
    if (ds && window.confirm('Remove this store?')) {
      data.stores = data.stores.filter(function (s) { return s.id !== ds.dataset.delstore; });
      saveLocal(); renderAll();
    }
  });

  /* ---------- connection, toast, menu ---------- */
  function updateConnection() {
    var on = navigator.onLine;
    $('#connectionTitle').textContent = on ? 'Online' : 'Offline mode';
    $('#connectionText').textContent = on ? 'Connection available' : 'Showing saved data';
    var icon = $('.offline-icon');
    if (icon && window.lucide) { icon.innerHTML = '<i data-lucide="' + (on ? 'wifi' : 'wifi-off') + '"></i>'; window.lucide.createIcons(); }
  }
  window.addEventListener('online', function () { updateConnection(); loadRemote(); });
  window.addEventListener('offline', updateConnection);

  var tt;
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(tt); tt = setTimeout(function () { t.classList.remove('show'); }, 3200);
  }

  var menuBtn = $('#mobileMenu');
  menuBtn.addEventListener('click', function () { $('#sidebar').classList.toggle('open'); });
  document.addEventListener('click', function (e) {
    var sb = $('#sidebar');
    if (sb.classList.contains('open') && !sb.contains(e.target) && !menuBtn.contains(e.target)) sb.classList.remove('open');
  });

  /* ---------- init ---------- */
  renderLoc();
  renderAll();
  updateConnection();
  loadRemote();
  if (window.lucide) window.lucide.createIcons();
  else window.addEventListener('load', function () { if (window.lucide) window.lucide.createIcons(); });
})();
