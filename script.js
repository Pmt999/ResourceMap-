/* Map app — single geo prompt, login-first, accurate first fix, live tracking,
   pin merge, routing, and pin removal on needer completion. Inline SVG pins only.
   UPDATE: Persist session login in sessionStorage to prevent bouncing to login after Post/reload.
*/

const ADMIN_DEFAULT = { username: 'admin', password: 'admin123' };
let adminCreds = null;
try { adminCreds = JSON.parse(localStorage.getItem('adminCreds') || 'null'); } catch { adminCreds = null; }
function getAdminUsername(){ return adminCreds?.username || ADMIN_DEFAULT.username; }
function getAdminPassword(){ return adminCreds?.password || ADMIN_DEFAULT.password; }

/* App state (shared in this browser). Users still log in each session/tab. */
let helpers = JSON.parse(localStorage.getItem('helpers') || '[]');
let registeredHelpers = JSON.parse(localStorage.getItem('registeredHelpers') || '[]');
let pickupRequests = JSON.parse(localStorage.getItem('pickupRequests') || '[]');
let pickupHistory = JSON.parse(localStorage.getItem('pickupHistory') || '[]');
let notifications = JSON.parse(localStorage.getItem('notifications') || '[]');

/* Session-scoped (per tab) */
let currentUser = { name:'', role:'' }; // restored from sessionStorage if present
let activeSection = 'map';

/* Session helpers */
function setSessionUser(u){ try { sessionStorage.setItem('SESSION_USER', JSON.stringify(u)); } catch{} }
function getSessionUser(){ try { return JSON.parse(sessionStorage.getItem('SESSION_USER')||'null'); } catch { return null; } }
function isSessionLoggedIn(){ return sessionStorage.getItem('SESSION_LOGGED_IN') === '1'; }

/* Saved map view (ignored until first GPS fix in the session) */
let savedMapView = null;
try { savedMapView = JSON.parse(localStorage.getItem('mapView') || 'null'); } catch { savedMapView = null; }

/* Geolocation */
let userLocation = { lat: 51.5209, lng: -0.0550 };
let userAccuracy = null;
let bestAccuracy = Infinity;
let geoWatchId = null;
let hasBootstrappedLocation = false;

/* Map + routing */
let map = null;
let markers = [];
let userMarker = null;
let userAccuracyCircle = null;
let routingControl = null;

const ONE_DAY = 24 * 60 * 60 * 1000;
const DESIRED_ACCURACY_M = 50;
const ACCEPTABLE_ACCURACY_M = 120;
const CLUSTER_DISTANCE_M = 30;

/* Elements */
const welcomeContainer = document.getElementById('welcomeContainer');
const appContainer = document.getElementById('appContainer');
const logoutBtn = document.getElementById('logoutBtn');

const loginSection = document.getElementById('loginSection');
const registerSection = document.getElementById('registerSection');
const showRegisterBtn = document.getElementById('showRegisterBtn');
const showLoginBtn = document.getElementById('showLoginBtn');

const sections = {
  map: document.getElementById('map'),
  post: document.getElementById('post'),
  history: document.getElementById('history'),
  notifications: document.getElementById('notifications'),
  admin: document.getElementById('admin'),
  manage: document.getElementById('manage')
};

const nav = {
  mapBtn: document.getElementById('mapBtn'),
  postBtn: document.getElementById('postBtn'),
  historyBtn: document.getElementById('historyBtn'),
  notifyBtn: document.getElementById('notifyBtn'),
  adminBtn: document.getElementById('adminBtn'),
  manageBtn: document.getElementById('manageBtn')
};

const welcomeNameEl = document.getElementById('welcomeName');
const roleSelect = document.getElementById('role');
const adminPasswordRow = document.getElementById('adminPasswordRow');
const adminPasswordInput = document.getElementById('adminPassword');

const authBrand = document.getElementById('authBrand');
const topbarBrand = document.getElementById('topbarBrand');
const mapRoleTitle = document.getElementById('mapRoleTitle');
const locateBtn = document.getElementById('locateBtn');

/* ===== Inline SVG pins (no external images) ===== */
function makePinIcon(colorHex = '#2A83F7') {
  const svg = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="41" viewBox="0 0 25 41">
       <defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%">
         <feOffset dy="1" in="SourceAlpha" result="o"/><feGaussianBlur stdDeviation="1" in="o" result="b"/>
         <feColorMatrix in="b" type="matrix"
          values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .25 0" result="sh"/>
         <feMerge><feMergeNode in="sh"/><feMergeNode in="SourceGraphic"/></feMerge>
       </filter></defs>
       <g filter="url(#s)">
         <path d="M12.5 0C5.6 0 0 5.6 0 12.5c0 9.5 11 18.5 11.6 19l.9.7.9-.7C14 31 25 22 25 12.5 25 5.6 19.4 0 12.5 0z" fill="${colorHex}" />
         <circle cx="12.5" cy="12" r="5" fill="#fff" opacity="0.85"/>
       </g>
     </svg>`
  );
  return L.divIcon({
    className: 'rm-pin',
    html: `<img alt="" src="data:image/svg+xml,${svg}" style="width:25px;height:41px;display:block">`,
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34]
  });
}
const blueIcon = makePinIcon('#2A83F7'); // user
const redIcon  = makePinIcon('#d33');    // resources

/* ===== Utils ===== */
function saveState() {
  localStorage.setItem('helpers', JSON.stringify(helpers));
  localStorage.setItem('registeredHelpers', JSON.stringify(registeredHelpers));
  localStorage.setItem('pickupRequests', JSON.stringify(pickupRequests));
  localStorage.setItem('pickupHistory', JSON.stringify(pickupHistory));
  localStorage.setItem('notifications', JSON.stringify(notifications));
}
function saveMapView() {
  if (!map) return;
  const c = map.getCenter();
  localStorage.setItem('mapView', JSON.stringify({ lat: c.lat, lng: c.lng, zoom: map.getZoom() }));
}
function escapeHtml(str){ if(!str) return ''; return str.replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
function haversineMeters(aLat,aLng,bLat,bLng){
  const R=6371000, toRad=d=>d*Math.PI/180;
  const dLat=toRad(bLat-aLat), dLng=toRad(bLng-aLng);
  const s1=Math.sin(dLat/2), s2=Math.sin(dLng/2);
  const aa=s1*s1 + Math.cos(toRad(aLat))*Math.cos(toRad(bLat))*s2*s2;
  return 2*R*Math.asin(Math.sqrt(aa));
}
function nearBy(aLat,aLng,bLat,bLng,within=CLUSTER_DISTANCE_M){
  if ([aLat,aLng,bLat,bLng].some(v=>typeof v!=='number'||Number.isNaN(v))) return false;
  return haversineMeters(aLat,aLng,bLat,bLng) <= within;
}
function mergeResourceStrings(existing, incoming){
  const clean = s => (s||'').split(/[•,]/).map(x=>x.trim()).filter(Boolean);
  const oldArr = clean(existing), newArr = clean(incoming);
  const seen = new Set(oldArr.map(x=>x.toLowerCase()));
  newArr.forEach(x=>{ if(!seen.has(x.toLowerCase())) oldArr.push(x); });
  return oldArr.join(' • ');
}

/* Roles + titles */
function getActiveHelpers(){ return (helpers||[]).filter(h => (h.resource||'').trim() !== ''); }
function updateMapHeaderTitle(){
  if (!mapRoleTitle) return;
  const r = currentUser.role;
  mapRoleTitle.textContent = r==='user' ? 'Find Resource in Map' : r==='helper' ? 'Post Resource in Map' : 'Resource Map';
}

/* Auth UI toggles */
roleSelect.addEventListener('change', () => {
  adminPasswordRow.style.display = (roleSelect.value === 'admin') ? 'block' : 'none';
  if (roleSelect.value !== 'admin') adminPasswordInput.value = '';
});
showRegisterBtn.addEventListener('click', () => { loginSection.style.display='none'; registerSection.style.display='block'; });
showLoginBtn.addEventListener('click', () => { registerSection.style.display='none'; loginSection.style.display='block'; });

/* ===== Single geolocation pipeline (one permission prompt) ===== */
function shouldAcceptPosition(pos){
  const acc = pos?.coords?.accuracy ?? Infinity;
  const lat = pos?.coords?.latitude, lng = pos?.coords?.longitude;
  if (lat==null || lng==null) return false;
  if (!isFinite(bestAccuracy)) return true;
  if (acc <= bestAccuracy) return true;
  if (acc <= ACCEPTABLE_ACCURACY_M) {
    const jump = haversineMeters(userLocation.lat, userLocation.lng, lat, lng);
    if (jump <= acc * 2.5) return true;
  }
  return false;
}
function startGeoPipeline(){
  if (!navigator.geolocation) { alert('Geolocation not supported.'); return; }
  if (geoWatchId != null) return;
  geoWatchId = navigator.geolocation.watchPosition(
    pos => {
      if (!shouldAcceptPosition(pos)) return;
      userLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      userAccuracy = pos.coords.accuracy || null;
      bestAccuracy = Math.min(bestAccuracy, userAccuracy ?? Infinity);
      updateMyLocationMarker();

      if (!hasBootstrappedLocation) {
        hasBootstrappedLocation = true;
        if (map) map.setView([userLocation.lat, userLocation.lng], 16, { animate: false });
        updateResourcesList(); renderNotifications(); renderHistory();
      }

      if (routingControl) {
        const wps = routingControl.getWaypoints();
        if (wps && wps.length >= 2) {
          routingControl.setWaypoints([
            L.latLng(userLocation.lat, userLocation.lng),
            wps[1].latLng
          ]);
        }
      }
    },
    err => { console.warn('watchPosition error:', err?.message || err); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
  );
}
function stopGeoWatch(){
  if (geoWatchId != null) { navigator.geolocation.clearWatch(geoWatchId); geoWatchId = null; }
}

/* Resume tracking when tab becomes visible */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && isSessionLoggedIn()) {
    startGeoPipeline();
    if (map) setTimeout(() => map.invalidateSize(true), 0);
  }
});

/* ===== App show/hide ===== */
function showApp() {
  welcomeContainer.style.display = 'none';
  appContainer.style.display = 'grid';
  logoutBtn.style.display = 'inline-block';
  if (authBrand) authBrand.style.display = 'none';
  if (topbarBrand) topbarBrand.style.display = 'flex';

  const isAdmin = currentUser.role === 'admin';
  nav.postBtn.style.display = currentUser.role === 'helper' ? 'block' : 'none';
  nav.notifyBtn.style.display = currentUser.role === 'helper' ? 'block' : 'none';
  nav.adminBtn.style.display = isAdmin ? 'block' : 'none';
  nav.manageBtn.style.display = isAdmin ? 'block' : 'none';

  welcomeNameEl.textContent = currentUser.name ? `Welcome, ${currentUser.name}` : '';
  updateMapHeaderTitle();
}
function showAuth() {
  welcomeContainer.style.display = 'flex';
  appContainer.style.display = 'none';
  logoutBtn.style.display = 'none';
  registerSection.style.display = 'none';
  loginSection.style.display = 'block';
  welcomeNameEl.textContent = '';
  if (authBrand) authBrand.style.display = 'flex';
  if (topbarBrand) authBrand && (topbarBrand.style.display = 'none');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ===== Navigation ===== */
function showSection(sectionId) {
  if ((sectionId === 'admin' || sectionId === 'manage') && currentUser.role !== 'admin') {
    alert('Admin access only.'); sectionId = 'map';
  }
  Object.values(sections).forEach(s => s.classList.remove('active'));
  if (sections[sectionId]) {
    sections[sectionId].classList.add('active');
    activeSection = sectionId;
  }
  if (sectionId === 'map') {
    updateMapHeaderTitle();
    initMap();
    updateResourcesList();
    if (map) setTimeout(() => map.invalidateSize(true), 0);
  } else if (sectionId === 'history') {
    renderHistory();
  } else if (sectionId === 'notifications') {
    renderNotifications();
  } else if (sectionId === 'admin') {
    renderAdmin();
  } else if (sectionId === 'manage') {
    loadAdminAccountForm();
  }
}
window.showSection = showSection;

/* ===== Login / Register / Logout ===== */
document.getElementById('loginForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('loginName').value.trim();
  const role = document.getElementById('role').value;
  if (!name) return alert('Please enter your name.');

  if (role === 'helper') {
    const found = registeredHelpers.find(h => h.name.toLowerCase() === name.toLowerCase());
    if (!found) return alert('Helper not registered. Please register first.');
  }
  if (role === 'admin') {
    if (name.toLowerCase() !== getAdminUsername().toLowerCase()) return alert('Invalid admin username.');
    const pw = adminPasswordInput.value; if (!pw) return alert('Please enter the admin password.');
    if (pw !== getAdminPassword()) return alert('Invalid admin password.');
  }

  currentUser = { name, role };
  sessionStorage.setItem('SESSION_LOGGED_IN', '1');
  setSessionUser(currentUser);

  showApp();
  initMap();          // build map UI first
  startGeoPipeline(); // then request location permission once & start tracking
  showSection('map');
});

document.getElementById('registerForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('regName').value.trim();
  const address = document.getElementById('regAddress').value.trim();
  const phone = document.getElementById('regPhone').value.trim();

  if (!name || !address || !phone) return alert('Please fill all fields.');
  if (registeredHelpers.find(h => h.name.toLowerCase() === name.toLowerCase())) {
    document.getElementById('registerStatus').textContent = 'This name is already registered.'; return;
  }

  const helperObj={name,address,phone,lat:null,lng:null,resource:''};
  registeredHelpers.push(helperObj);
  helpers.push(helperObj);
  saveState();

  document.getElementById('registerStatus').textContent='Registered successfully! You can login now.';
  alert(`Registered as Helper: ${name}`);
  document.getElementById('registerForm').reset();
  setTimeout(()=>{
    document.getElementById('registerStatus').textContent='';
    registerSection.style.display='none';
    loginSection.style.display='block';
  },1200);
});

logoutBtn.addEventListener('click', () => {
  if (!confirm('Are you sure you want to logout?')) return;
  currentUser = { name:'', role:'' };
  sessionStorage.removeItem('SESSION_LOGGED_IN');
  sessionStorage.removeItem('SESSION_USER');
  stopGeoWatch();
  hasBootstrappedLocation = false;
  bestAccuracy = Infinity;
  if (map){ try { map.remove(); } catch{} map=null; userMarker=null; userAccuracyCircle=null; markers=[]; }
  routingControl && map?.removeControl?.(routingControl); routingControl=null;
  showAuth();
});

/* ===== Map & markers ===== */
function initMap() {
  if (!map) {
    try {
      const initialCenter = [userLocation.lat, userLocation.lng];
      const initialZoom = 15;
      map = L.map('mapContainer',{center:initialCenter,zoom:initialZoom,preferCanvas:true,scrollWheelZoom:true});
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
        attribution:'© OpenStreetMap contributors',maxZoom:19,detectRetina:true,updateWhenIdle:true,updateWhenZooming:false
      }).addTo(map);
      map.on('moveend', () => { if (hasBootstrappedLocation) saveMapView(); });
      map.on('zoomend', () => { if (hasBootstrappedLocation) saveMapView(); });
    } catch (err) { document.getElementById('mapError').style.display='block'; return; }
  }
  updateMap();
}

function updateMyLocationMarker(){
  if (!map) return;
  if (!userMarker) {
    userMarker = L.marker([userLocation.lat, userLocation.lng], { title: 'Your Location', icon: blueIcon }).addTo(map);
    userMarker.bindPopup('Your Location');
  } else {
    userMarker.setLatLng([userLocation.lat, userLocation.lng]);
  }
  if (userAccuracy != null && !isNaN(userAccuracy)) {
    if (!userAccuracyCircle) {
      userAccuracyCircle = L.circle([userLocation.lat, userLocation.lng], {
        radius: userAccuracy, color: '#3b82f6', weight: 2, fillColor: '#3b82f6', fillOpacity: 0.15
      }).addTo(map);
    } else {
      userAccuracyCircle.setLatLng([userLocation.lat, userLocation.lng]);
      userAccuracyCircle.setRadius(userAccuracy);
    }
  } else if (userAccuracyCircle) {
    try { map.removeLayer(userAccuracyCircle); } catch {}
    userAccuracyCircle = null;
  }
}

function startRoute(fromLatLng, toLatLng){
  if (!map) return;
  if (routingControl){ map.removeControl(routingControl); routingControl = null; }
  routingControl = L.Routing.control({
    waypoints: [ L.latLng(fromLatLng[0], fromLatLng[1]), L.latLng(toLatLng[0], toLatLng[1]) ],
    router: L.Routing.osrmv1({ serviceUrl: 'https://router.project-osrm.org/route/v1' }),
    addWaypoints: false, draggableWaypoints: false, routeWhileDragging: false,
    show: false, fitSelectedRoutes: false, showAlternatives: false,
    lineOptions: { addWaypoints:false, styles:[{ weight: 6, opacity: 0.85 }] },
    createMarker: (i, wp) => L.marker(wp.latLng, { icon: i===0 ? blueIcon : redIcon })
  }).addTo(map);
}
function clearRoute(){ if (routingControl && map){ map.removeControl(routingControl); routingControl = null; } }

function updateMap(){
  if (!map) return;
  const curCenter = map.getCenter();
  const curZoom = map.getZoom();

  markers.forEach(m=>{ if(map.hasLayer(m)) map.removeLayer(m); });
  markers = [];

  updateMyLocationMarker();

  getActiveHelpers().forEach((h, idx)=>{
    if (typeof h.lat !== 'number' || typeof h.lng !== 'number') return;
    const m=L.marker([h.lat, h.lng], { title: h.name, icon: redIcon }).addTo(map);

    let actionsHtml = '';
    if (currentUser.role === 'user') {
      const exists = pickupRequests.some(r =>
        r.helperName?.toLowerCase()===h.name.toLowerCase() &&
        r.neederName?.toLowerCase()===currentUser.name.toLowerCase() &&
        r.status==='requested' &&
        ((typeof r.helperLat==='number' && typeof r.helperLng==='number') ? nearBy(r.helperLat, r.helperLng, h.lat, h.lng) : true)
      );
      const btnId = `pinreq_${h.name.replace(/\W/g,'_')}_${idx}`;
      actionsHtml = `<div style="margin-top:.35rem">
          <button id="${btnId}" class="request-btn" ${exists?'disabled':''}>${exists ? 'Requested' : 'Request Pickup'}</button>
        </div>`;
      m.on('popupopen', () => {
        const b = document.getElementById(btnId);
        if (b && !b.disabled) b.onclick = () => requestPickupByHelperName(h.name, h.lat, h.lng);
      });
    }

    m.bindPopup(`<b>${escapeHtml(h.name)}</b><br>${escapeHtml(h.resource || '')}<br>Phone: ${escapeHtml(h.phone || 'N/A')}${actionsHtml}`);
    markers.push(m);
  });

  map.setView(curCenter, curZoom, { animate: false });
}

/* ===== Resources list and actions ===== */
function updateResourcesList(){
  const list=document.getElementById('resourcesList'); list.innerHTML='';
  const active=getActiveHelpers();

  if (!active.length){ list.innerHTML='<p class="muted">No resources posted yet.</p>'; return; }

  active.forEach((h, idx)=>{
    const item=document.createElement('div'); item.className='resource-item';
    let actions='';

    if (currentUser.role==='user'){
      const exists=pickupRequests.some(r =>
        r.helperName?.toLowerCase()===h.name.toLowerCase() &&
        r.neederName?.toLowerCase()===currentUser.name.toLowerCase() &&
        r.status==='requested' &&
        ((typeof r.helperLat==='number' && typeof r.helperLng==='number') ? nearBy(r.helperLat, r.helperLng, h.lat, h.lng) : true)
      );
      actions=`<button ${exists?'disabled':''} class="request-btn" data-name="${h.name}" data-lat="${h.lat}" data-lng="${h.lng}">${exists?'Requested':'Request Pickup'}</button>`;
    }

    if (currentUser.role==='helper' && currentUser.name.toLowerCase()===h.name.toLowerCase()){
      actions+=` <button class="remove-resource-btn" data-name="${h.name}" data-lat="${h.lat}" data-lng="${h.lng}">Remove Resource</button>`;
    }

    item.innerHTML=`<div>
        <strong>${escapeHtml(h.name)}</strong><br>
        <small class="muted">Resources:</small> ${escapeHtml(h.resource||'—')}<br>
        <small class="muted">Address:</small> ${escapeHtml(h.address||'—')}<br>
        <small class="muted">Phone:</small> ${escapeHtml(h.phone||'—')}
      </div>
      <div>${actions}</div>`;
    list.appendChild(item);
  });

  document.querySelectorAll('.request-btn').forEach(b=>b.addEventListener('click',()=>{
    const name=b.getAttribute('data-name');
    const lat=parseFloat(b.getAttribute('data-lat'));
    const lng=parseFloat(b.getAttribute('data-lng'));
    requestPickupByHelperName(name, lat, lng);
  }));
  document.querySelectorAll('.remove-resource-btn').forEach(b=>b.addEventListener('click',()=>{
    const name=b.getAttribute('data-name');
    const lat=parseFloat(b.getAttribute('data-lat'));
    const lng=parseFloat(b.getAttribute('data-lng'));
    if (!confirm('Remove this posted resource?')) return;
    const hi=helpers.findIndex(x=>x.name.toLowerCase()===name.toLowerCase() && nearBy(x.lat,x.lng,lat,lng));
    if (hi>=0){ helpers[hi].resource=''; saveState(); }
    updateResourcesList();
    updateMap();
  }));
}

/* Locate Me */
if (locateBtn){
  locateBtn.addEventListener('click', ()=>{
    if (!map) return;
    const z = Math.max(map.getZoom() || 13, 16);
    map.setView([userLocation.lat, userLocation.lng], z, { animate: true });
  });
}

/* ===== Requests / History / Notifications ===== */
function requestPickupByHelperName(helperName, lat=null, lng=null){
  if (currentUser.role!=='user') return alert('Only needers can request pickup.');
  const nameLc = (helperName||'').toLowerCase();
  const candidates = getActiveHelpers().filter(x => (x.name||'').toLowerCase()===nameLc);
  if (!candidates.length) return alert('Resource not found.');
  let h = candidates[0];
  if (lat!=null && lng!=null){ const hit = candidates.find(c => nearBy(c.lat, c.lng, lat, lng)); if (hit) h = hit; }
  else if (candidates.length > 1) { h = candidates.slice().sort((a,b)=>haversineMeters(userLocation.lat,userLocation.lng,a.lat,a.lng)-haversineMeters(userLocation.lat,userLocation.lng,b.lat,b.lng))[0]; }

  const nowMs = Date.now();
  const id='req_'+nowMs;
  const req={ id, helperName:h.name, helperPhone:h.phone||'N/A', helperLat:h.lat, helperLng:h.lng,
    neederName:currentUser.name, resource:h.resource||'N/A', status:'requested',
    timestamp:new Date(nowMs).toLocaleString(), timestampMs: nowMs,
    neederLat:userLocation.lat, neederLng:userLocation.lng, neederAddress:'' };

  pickupRequests.push(req);
  notifications.push({id,helperName:h.name,message:`Pickup requested by ${currentUser.name} for "${req.resource}".`,requestId:id,timestamp:req.timestamp});
  saveState();
  reverseGeocode(req.neederLat,req.neederLng).then(addr=>{const r=pickupRequests.find(x=>x.id===id); if(r){r.neederAddress=addr; saveState();}});
  alert('Pickup requested. Helper will be notified.');
  updateResourcesList(); renderNotifications(); updateMap();
}
window.requestPickup = requestPickupByHelperName;

async function confirmPickupRequest(requestId){
  const idx=pickupRequests.findIndex(r=>r.id===requestId);
  if (idx<0) return alert('Request not found.');
  const r=pickupRequests[idx];
  if (currentUser.role!=='helper' || currentUser.name.toLowerCase()!==r.helperName.toLowerCase()) return alert('You are not authorized to confirm this request.');
  if (!confirm(`Confirm pickup for ${r.neederName} (resource: ${r.resource})?`)) return;

  const helperRec=registeredHelpers.find(h=>h.name.toLowerCase()===r.helperName.toLowerCase());
  const helperLat = (typeof r.helperLat==='number') ? r.helperLat : (helperRec?.lat ?? null);
  const helperLng = (typeof r.helperLng==='number') ? r.helperLng : (helperRec?.lng ?? null);

  let helperAddress=''; if (helperLat!=null && helperLng!=null){ helperAddress = await reverseGeocode(helperLat,helperLng) || helperRec?.address || ''; } else { helperAddress = helperRec?.address || ''; }
  let neederAddress=r.neederAddress||''; if(!neederAddress && r.neederLat && r.neederLng){ const revN=await reverseGeocode(r.neederLat,r.neederLng); if(revN) neederAddress=revN; }

  const nowMs = Date.now();
  pickupRequests[idx].status='confirmed';
  pickupRequests[idx].confirmedAt = new Date(nowMs).toLocaleString();
  pickupRequests[idx].confirmedAtMs = nowMs;

  pickupHistory.push({
    id:r.id, helperName:r.helperName, helperPhone:r.helperPhone, helperAddress,
    helperLat: helperLat ?? null, helperLng: helperLng ?? null,
    neederName:r.neederName, neederAddress, neederLat: r.neederLat ?? null, neederLng: r.neederLng ?? null,
    resource:r.resource, timestamp: pickupRequests[idx].confirmedAt, timestampMs: nowMs,
    helperCompleted:false, neederCompleted:false, helperRating:null, helperFeedback:'',
    neederRating:null, neederFeedback:'', completedAt:null, hideFromNeeder:false, hideFromHelper:false
  });

  notifications = notifications.filter(n => n.requestId !== requestId);
  saveState();

  printReceipt({ helperName:r.helperName, helperPhone:r.helperPhone, helperAddress, neederName:r.neederName, neederAddress, resource:r.resource, timestamp:pickupRequests[idx].confirmedAt });

  updateMap(); updateResourcesList(); renderNotifications(); renderHistory();
}
window.confirmPickupRequest = confirmPickupRequest;

function removeResourcePinForHistory(rec){
  if (!rec) return;
  const i = helpers.findIndex(h =>
    h.name?.toLowerCase() === (rec.helperName||'').toLowerCase() &&
    typeof h.lat==='number' && typeof h.lng==='number' &&
    (typeof rec.helperLat==='number' && typeof rec.helperLng==='number' ? nearBy(h.lat, h.lng, rec.helperLat, rec.helperLng) : true)
  );
  if (i >= 0) { helpers[i].resource = ''; saveState(); }
}

function renderNotifications(){
  const list=document.getElementById('notificationList'); list.innerHTML='';
  if (currentUser.role!=='helper'){ list.innerHTML='<p class="muted">Login as a helper to see notifications.</p>'; return; }
  const mine=notifications.filter(n=>n.helperName.toLowerCase()===currentUser.name.toLowerCase());
  if (!mine.length){ list.innerHTML='<p class="muted">No notifications yet.</p>'; return; }
  mine.forEach(n=>{
    const req=pickupRequests.find(r=>r.id===n.requestId);
    const div=document.createElement('div'); div.className='notification-item';
    let inner=`<div><strong>${n.message}</strong><br><small class="muted">${n.timestamp}</small></div>`;
    if (req){ inner+=`<div>${req.status==='requested'?`<button class="confirm-btn" data-id="${req.id}">Confirm & Print Receipt</button>`:`<small class="muted">Status: ${req.status}</small>`}</div>`; }
    div.innerHTML=inner; list.appendChild(div);
  });
  document.querySelectorAll('.confirm-btn').forEach(b=>b.addEventListener('click',()=>{const id=b.getAttribute('data-id');confirmPickupRequest(id);}));
}

function renderHistory(){
  const list=document.getElementById('historyList'); list.innerHTML='';
  if (!pickupHistory.length){ list.innerHTML='<p class="muted">No pickups recorded yet.</p>'; return; }

  let records = pickupHistory.slice();
  if (currentUser.role !== 'admin') {
    const cutoff = Date.now() - ONE_DAY;
    records = records.filter(h => {
      if (currentUser.role==='user' && h.hideFromNeeder) return false;
      if (currentUser.role==='helper' && h.hideFromHelper) return false;
      const ms = typeof h.timestampMs === 'number'
        ? h.timestampMs
        : (typeof h.confirmedAtMs === 'number' ? h.confirmedAtMs : (Date.parse(h.timestamp) || 0));
      return ms >= cutoff;
    });
  }

  if (!records.length){
    list.innerHTML = (currentUser.role==='admin')
      ? '<p class="muted">No pickups recorded yet.</p>'
      : '<p class="muted">No pickups in the last 24 hours.</p>';
    return;
  }

  records.reverse().forEach(h=>{
    const div=document.createElement('div'); div.className='history-item';
    let actionBtn=''; let extraBtns='';

    if (currentUser.role==='user'&&currentUser.name.toLowerCase()===(h.neederName||'').toLowerCase()){
      if (!h.neederCompleted){ actionBtn=`<button class="complete-btn" data-type="needer" data-id="${h.id}">Mark Received</button>`; }
      extraBtns += `<button class="direction-btn" data-id="${h.id}">Get Directions</button>`;
    }
    if (currentUser.role==='helper'&&currentUser.name.toLowerCase()===(h.helperName||'').toLowerCase()){
      if (!h.helperCompleted){ actionBtn=`<button class="complete-btn" data-type="helper" data-id="${h.id}">Mark Given</button>`; }
    }

    const canPrint=(currentUser.role==='user'&&currentUser.name.toLowerCase()===(h.neederName||'').toLowerCase())||(currentUser.role==='helper'&&currentUser.name.toLowerCase()===(h.helperName||'').toLowerCase())||(currentUser.role==='admin');
    const printBtn=canPrint?`<button class="print-history-btn" data-id="${h.id}">Print Receipt</button>`:'';

    const statusBits=[h.helperCompleted?'Helper ✅':'Helper ❌', h.neederCompleted?'Needer ✅':'Needer ❌']; if (h.completedAt) statusBits.push(`Completed • ${h.completedAt}`);
    const ratingText=v=>v?'★'.repeat(v)+'☆'.repeat(5-v):'—';
    div.innerHTML=`<div>
        <strong>${escapeHtml(h.helperName)}</strong> — ${escapeHtml(h.resource)}<br>
        <small class="muted">Picked up by ${escapeHtml(h.neederName)} • ${escapeHtml(h.timestamp)}</small><br>
        <small class="muted">Status:</small> ${statusBits.join(' • ')}<br>
        <small class="muted">Needer Rating:</small> ${ratingText(h.neederRating)} ${h.neederFeedback?` — “${escapeHtml(h.neederFeedback)}”`:''}<br>
        <small class="muted">Helper Rating:</small> ${ratingText(h.helperRating)} ${h.helperFeedback?` — “${escapeHtml(h.helperFeedback)}”`:''}
      </div>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">${actionBtn}${extraBtns}${printBtn}</div>`;
    list.appendChild(div);
  });

  document.querySelectorAll('.print-history-btn').forEach(btn=>btn.addEventListener('click',()=>{
    const id=btn.getAttribute('data-id');const h=pickupHistory.find(x=>x.id===id);if(!h)return;
    printReceipt({helperName:h.helperName,helperPhone:h.helperPhone,helperAddress:h.helperAddress||'',neederName:h.neederName,neederAddress:h.neederAddress||'',resource:h.resource,timestamp:h.timestamp});
  }));
  document.querySelectorAll('.complete-btn').forEach(btn=>btn.addEventListener('click',()=>{
    const id=btn.getAttribute('data-id');const type=btn.getAttribute('data-type');openRatingModal(id,type);
  }));
  document.querySelectorAll('.direction-btn').forEach(btn=>btn.addEventListener('click',()=>{
    const id=btn.getAttribute('data-id'); const rec=pickupHistory.find(x=>x.id===id); if(!rec) return;
    const from = (rec.neederLat!=null && rec.neederLng!=null) ? [rec.neederLat, rec.neederLng] : [userLocation.lat, userLocation.lng];
    let to = null;
    if (rec.helperLat!=null && rec.helperLng!=null) to = [rec.helperLat, rec.helperLng];
    else {
      const h = registeredHelpers.find(v => v.name.toLowerCase() === rec.helperName.toLowerCase());
      if (h && typeof h.lat === 'number' && typeof h.lng === 'number') to = [h.lat, h.lng];
    }
    if (!to){ alert('Helper location not available.'); return; }
    startRoute(from, to);
    showSection('map');
  }));
}

/* ===== Rating modal (remove pin on needer completion) ===== */
function openRatingModal(historyId,who){
  const hx=pickupHistory.find(h=>h.id===historyId); if(!hx) return;
  if (who==='helper'&&hx.helperCompleted) return alert('Already marked complete.');
  if (who==='needer'&&hx.neederCompleted) return alert('Already marked complete.');
  const backdrop=document.createElement('div'); backdrop.className='rm-modal-backdrop';
  const modal=document.createElement('div'); modal.className='rm-modal';
  modal.innerHTML=`<h3>Rate & Feedback (${who==='helper'?'Helper → Needer':'Needer → Helper'})</h3>
    <div class="rm-stars" aria-label="Choose rating from 1 to 5 stars">
      <span class="rm-star" data-val="1">★</span><span class="rm-star" data-val="2">★</span><span class="rm-star" data-val="3">★</span><span class="rm-star" data-val="4">★</span><span class="rm-star" data-val="5">★</span>
    </div>
    <textarea class="rm-text" placeholder="Optional feedback (e.g., timing, quality, notes)"></textarea>
    <div class="rm-actions"><button class="rm-btn cancel">Cancel</button><button class="rm-btn submit">Submit</button></div>`;
  backdrop.appendChild(modal); document.body.appendChild(backdrop);
  let rating=0; const stars=modal.querySelectorAll('.rm-star'); const text=modal.querySelector('.rm-text'); const cancelBtn=modal.querySelector('.rm-btn.cancel'); const submitBtn=modal.querySelector('.rm-btn.submit');
  function paint(n){stars.forEach(s=>s.classList.toggle('active',parseInt(s.dataset.val,10)<=n));}
  stars.forEach(s=>{s.addEventListener('mouseenter',()=>paint(parseInt(s.dataset.val,10)));s.addEventListener('mouseleave',()=>paint(rating));s.addEventListener('click',()=>{rating=parseInt(s.dataset.val,10);paint(rating);});});
  cancelBtn.addEventListener('click',()=>document.body.removeChild(backdrop));
  submitBtn.addEventListener('click',()=>{
    if (rating<1) return alert('Please select a star rating (1–5).');
    const feedback=text.value.trim();
    const i=pickupHistory.findIndex(h=>h.id===historyId); if(i<0) return;
    if (who==='helper'){ pickupHistory[i].helperCompleted=true; pickupHistory[i].helperRating=rating; pickupHistory[i].helperFeedback=feedback; }
    else {
      pickupHistory[i].neederCompleted=true; pickupHistory[i].neederRating=rating; pickupHistory[i].neederFeedback=feedback;
      removeResourcePinForHistory(pickupHistory[i]);
      clearRoute();
      updateMap();
      updateResourcesList();
    }
    const rec=pickupHistory[i]; if(rec.helperCompleted&&rec.neederCompleted&&!rec.completedAt){ rec.completedAt=new Date().toLocaleString(); }
    saveState(); document.body.removeChild(backdrop); renderHistory(); if (activeSection==='admin') renderAdmin();
  });
}

/* ===== Reverse geocode + print helpers ===== */
async function reverseGeocode(lat,lng){
  try{
    const res=await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`);
    const data=await res.json(); const a=data.address||{};
    const line1=(a.house_number&&a.road)?`${a.house_number} ${a.road}`:(a.road||a.pedestrian||a.residential||a.cycleway||a.footway||'');
    const line2=[a.suburb,a.city||a.town||a.village||a.hamlet].filter(Boolean).join(', ');
    const county=a.county||a.state_district||''; const postcode=a.postcode||''; const country=(a.country_code?a.country_code.toUpperCase():(a.country||''));
    return [line1,line2,county,postcode,country].filter(Boolean).join(', ');
  }catch{return '';}
}
function printReceipt({helperName,helperPhone,helperAddress,neederName,neederAddress,resource,timestamp}){
  const content=`<html><head><title>Pickup Receipt</title><meta name="viewport" content="width=device-width,initial-scale=1" /><style>body{font-family:'Poppins',sans-serif;padding:2rem;color:#0f1720}h1{color:#2563eb;margin-bottom:.5rem}.details{margin-top:1rem;font-size:1rem;line-height:1.5}.details p{margin:.45rem 0}.print-btn{margin-top:1.25rem;padding:.6rem 1rem;background:#2563eb;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:700}@media print{.print-btn{display:none}}</style></head><body><h1>Pickup Receipt</h1><div class="details"><p><strong>Helper:</strong> ${escapeHtml(helperName)}</p><p><strong>Helper Phone:</strong> ${escapeHtml(helperPhone||'N/A')}</p><p><strong>Helper Address:</strong> ${escapeHtml(helperAddress||'N/A')}</p><p><strong>Needer:</strong> ${escapeHtml(neederName)}</p><p><strong>Needer Address:</strong> ${escapeHtml(neederAddress||'N/A')}</p><p><strong>Resource(s):</strong> ${escapeHtml(resource)}</p><p><strong>Date & Time:</strong> ${escapeHtml(timestamp)}</p></div><button class="print-btn" onclick="window.print()">Print Receipt</button></body></html>`;
  const w=window.open('','_blank','width=600,height=700'); w.document.open(); w.document.write(content); w.document.close();
}
function printFullRecord(obj){ printReceipt(obj); }

/* Admin helpers (unchanged behavior) */
function adminItemRow(labelHtml,actionHtml=''){ const div=document.createElement('div'); div.className='admin-item'; div.innerHTML=`<div>${labelHtml}</div><div style="display:flex;gap:.4rem;flex-wrap:wrap">${actionHtml}</div>`; return div; }
async function adminPrintFromRequest(req){
  let helperAddress='';
  const helperRec=registeredHelpers.find(h=>h.name.toLowerCase()===req.helperName.toLowerCase());
  const hLat = (typeof req.helperLat==='number') ? req.helperLat : (helperRec?.lat ?? null);
  const hLng = (typeof req.helperLng==='number') ? req.helperLng : (helperRec?.lng ?? null);
  if (hLat!=null&&hLng!=null){ helperAddress=await reverseGeocode(hLat,hLng)||helperRec?.address||''; } else { helperAddress=helperRec?.address||''; }
  let neederAddress=req.neederAddress||''; if (!neederAddress&&req.neederLat&&req.neederLng){ neederAddress=await reverseGeocode(req.neederLat,req.neederLng)||''; }
  printFullRecord({ helperName:req.helperName,helperPhone:req.helperPhone,helperAddress, neederName:req.neederName,neederAddress, resource:req.resource,timestamp:req.confirmedAt||req.timestamp });
}
function printFullRecordFromHistory(h){
  const content=`<html><head><title>Pickup Record</title><meta name="viewport" content="width=device-width,initial-scale=1" /><style>
    body{font-family:'Poppins',sans-serif;padding:2rem;color:#0f1720}
    h1{color:#2563eb;margin-bottom:.5rem}
    .details p{margin:.35rem 0}
    .section{margin-top:1rem}
    .print-btn{margin-top:1.25rem;padding:.6rem 1rem;background:#2563eb;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:700}
    @media print{.print-btn{display:none}}
  </style></head><body>
    <h1>Pickup Record</h1>
    <div class="section details">
      <p><strong>Helper:</strong> ${escapeHtml(h.helperName)}</p>
      <p><strong>Helper Phone:</strong> ${escapeHtml(h.helperPhone||'N/A')}</p>
      <p><strong>Helper Address:</strong> ${escapeHtml(h.helperAddress||'N/A')}</p>
      <p><strong>Needer:</strong> ${escapeHtml(h.neederName)}</p>
      <p><strong>Needer Address:</strong> ${escapeHtml(h.neederAddress||'N/A')}</p>
      <p><strong>Resource(s):</strong> ${escapeHtml(h.resource)}</p>
      <p><strong>Confirmed At:</strong> ${escapeHtml(h.timestamp||'')}</p>
      <p><strong>Completed At:</strong> ${escapeHtml(h.completedAt||'—')}</p>
    </div>
    <button class="print-btn" onclick="window.print()">Print</button>
  </body></html>`;
  const w=window.open('','_blank','width=700,height=800'); w.document.open(); w.document.write(content); w.document.close();
}
function clearNeederHistory(){ if (!confirm('Hide all history from Needer views? Admin will still see everything.')) return; pickupHistory = pickupHistory.map(h => ({ ...h, hideFromNeeder: true })); saveState(); renderAdmin(); }
function clearHelperHistory(){ if (!confirm('Hide all history from Helper views? Admin will still see everything.')) return; pickupHistory = pickupHistory.map(h => ({ ...h, hideFromHelper: true })); saveState(); renderAdmin(); }
function adminMarkComplete(historyId, who){
  const i = pickupHistory.findIndex(h=>h.id===historyId);
  if (i<0) return;
  if (who==='helper') pickupHistory[i].helperCompleted = true;
  if (who==='needer') { pickupHistory[i].neederCompleted = true; removeResourcePinForHistory(pickupHistory[i]); clearRoute(); updateMap(); updateResourcesList(); }
  if (pickupHistory[i].helperCompleted && pickupHistory[i].neederCompleted && !pickupHistory[i].completedAt){ pickupHistory[i].completedAt = new Date().toLocaleString(); }
  saveState(); renderAdmin();
}
window.confirmPickupRequest=confirmPickupRequest;
window.clearNeederHistory=clearNeederHistory;
window.clearHelperHistory=clearHelperHistory;
window.adminMarkComplete=adminMarkComplete;

/* Manage Account */
function loadAdminAccountForm(){
  if (currentUser.role!=='admin') return;
  const userField=document.getElementById('adminUserField');
  const passField=document.getElementById('adminPassField');
  const pass2Field=document.getElementById('adminPassConfirmField');
  const statusEl=document.getElementById('adminAccountStatus');
  if (!userField) return;
  userField.value = getAdminUsername();
  passField.value = '';
  pass2Field.value = '';
  statusEl.textContent = '';
}
document.getElementById('adminAccountForm').addEventListener('submit', e => {
  e.preventDefault();
  const userField=document.getElementById('adminUserField');
  const passField=document.getElementById('adminPassField');
  const pass2Field=document.getElementById('adminPassConfirmField');
  const statusEl=document.getElementById('adminAccountStatus');

  const newUser=(userField.value||'').trim();
  const pw1=passField.value||'';
  const pw2=pass2Field.value||'';

  if (!newUser) { statusEl.textContent='Username cannot be empty.'; return; }
  if (pw1 || pw2) {
    if (pw1 !== pw2) { statusEl.textContent='Passwords do not match.'; return; }
    adminCreds = { username: newUser, password: pw1 };
  } else {
    adminCreds = { username: newUser, password: getAdminPassword() };
  }
  localStorage.setItem('adminCreds', JSON.stringify(adminCreds));
  statusEl.textContent='Saved. Changes apply immediately.';
  if (currentUser.role==='admin') { currentUser.name = newUser; welcomeNameEl.textContent = `Welcome, ${currentUser.name}`; setSessionUser(currentUser); }
});

/* ===== Bootstrap: restore session if present, otherwise show login ===== */
window.onload=()=>{
  const sessUser = getSessionUser();
  if (isSessionLoggedIn() && sessUser && sessUser.name && sessUser.role) {
    currentUser = sessUser;
    showApp();
    initMap();
    startGeoPipeline();
    showSection('map');
  } else {
    showAuth();
  }
};

/* ===== Locate control ===== */
if (locateBtn){
  locateBtn.addEventListener('click', ()=>{
    if (!map) return;
    const z = Math.max(map.getZoom() || 13, 16);
    map.setView([userLocation.lat, userLocation.lng], z, { animate: true });
  });
}

/* ===== POST RESOURCE (helper only) — MERGE if same place ===== */
document.getElementById('resourceForm').addEventListener('submit', e => {
  e.preventDefault();
  const text = document.getElementById('resourcePost').value.trim();
  if (!text) return alert('Enter a resource.');
  if (currentUser.role!=='helper') return alert('Only helpers can post resources.');

  const lat = userLocation.lat;
  const lng = userLocation.lng;

  let helperRecord = registeredHelpers.find(h=>h.name.toLowerCase()===currentUser.name.toLowerCase());
  if (!helperRecord){
    helperRecord = { name: currentUser.name, address:'Not provided', phone:'Not provided', lat, lng, resource:'' };
    registeredHelpers.push(helperRecord);
  } else {
    helperRecord.lat = lat; helperRecord.lng = lng;
  }

  const idx = helpers.findIndex(h =>
    h.name.toLowerCase() === currentUser.name.toLowerCase() &&
    typeof h.lat === 'number' && typeof h.lng === 'number' &&
    nearBy(h.lat, h.lng, lat, lng)
  );

  if (idx >= 0) {
    helpers[idx].resource = mergeResourceStrings(helpers[idx].resource, text);
  } else {
    helpers.push({
      name: currentUser.name,
      address: helperRecord.address || 'Not provided',
      phone: helperRecord.phone || 'Not provided',
      lat, lng,
      resource: text
    });
  }

  saveState();
  document.getElementById('resourceForm').reset();
  alert('Resource posted (appended to your current pin if same place).');
  updateMap();
  updateResourcesList();
  showSection('map');
});
