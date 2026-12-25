/* ============================================================
   IQgarage Admin - Frontend Logic
   ============================================================ */

if (localStorage.getItem('adminLoggedIn') !== 'true') {
  window.location.replace('login.html');
}

const state = {
  orders: [],
  allOrders: [],
  spareparts: [],
  inventoryCategory: '',
  status: '',
  search: '',
  page: 1,
  selected: new Set(),
  modalOrder: null,
  lastCheckedPlat: '',
  searchTimer: null,
  orderItems: [],
  adminSlots: [],
  adminJam: '',
};

const ITEMS_PER_PAGE = 5;
const LATE_TOLERANCE_MINUTES = 10;

function localDateString(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const rupiahFormatter = new Intl.NumberFormat('id-ID');
const dateFormatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const STATUS_CLASS = {
  Booking: 'booking',
  Antre: 'antre',
  Dikerjakan: 'dikerjakan',
  Selesai: 'selesai',
  Dibatalkan: 'dibatalkan',
};

const COPY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="9" y="9" width="12" height="12" rx="2"></rect>
  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
</svg>`;

/* ============================ HELPERS ============================ */

function formatRupiah(value) {
  return `Rp ${rupiahFormatter.format(Number(value) || 0)}`;
}

function formatNumber(value) {
  return rupiahFormatter.format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return '-';
  const parsed = new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return String(value);
  return dateFormatter.format(parsed);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return char;
    }
  });
}

function normalizePlat(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

function getItemCategory(item) {
  if (!item) return '';
  return String(item.category ?? item.kategori ?? item.category_name ?? item.type ?? '')
    .trim()
    .toLowerCase();
}

function canonicalCategory(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'oli') return 'Oli';
  if (raw === 'sparepart') return 'Sparepart';
  if (raw === 'jasa') return 'Jasa';
  return '';
}

async function api(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const separator = url.includes('?') ? '&' : '?';
  const requestUrl = method === 'GET' ? `${url}${separator}_t=${Date.now()}` : url;
  const config = {
    cache: 'no-store',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  };
  const response = await fetch(requestUrl, config);
  let data = null;
  try {
    data = await response.json();
  } catch (err) {
    data = null;
  }
  if (!response.ok) {
    throw new Error((data && data.message) || 'Terjadi kesalahan pada server');
  }
  return data;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const label = type === 'success' ? 'Berhasil' : type === 'error' ? 'Gagal' : 'Info';
  toast.innerHTML = `<span class="toast-icon"><strong>${label}:</strong></span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 320);
  }, 3600);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    showToast(`Kode ${text} disalin ke clipboard`, 'success');
  } catch (err) {
    showToast('Gagal menyalin kode tracking', 'error');
  }
}

/* ============================ LOAD DATA ============================ */

function setTableLoading(loading) {
  const loadingEl = document.getElementById('orders-loading');
  const wrapEl = document.getElementById('table-wrap');
  const emptyEl = document.getElementById('orders-empty');
  const paginationEl = document.getElementById('orders-pagination');
  if (loading) {
    loadingEl.classList.remove('hidden');
    wrapEl.classList.add('hidden');
    emptyEl.classList.add('hidden');
    if (paginationEl) paginationEl.classList.add('hidden');
  } else {
    loadingEl.classList.add('hidden');
  }
}

let ordersFetchSeq = 0;
let statsFetchSeq = 0;
let stockFetchSeq = 0;

async function fetchOrders() {
  const seq = ++ordersFetchSeq;
  setTableLoading(true);
  const params = new URLSearchParams();
  if (state.status) params.set('status', state.status);
  if (state.search) params.set('search', state.search);
  const query = params.toString();

  try {
    const data = await api(`/api/orders${query ? `?${query}` : ''}`);
    if (seq !== ordersFetchSeq) return;
    state.orders = Array.isArray(data) ? data : [];
    renderOrders();
  } catch (err) {
    if (seq !== ordersFetchSeq) return;
    state.orders = [];
    renderOrders();
    showToast(err.message, 'error');
  } finally {
    if (seq === ordersFetchSeq) setTableLoading(false);
  }
}

async function loadStats() {
  const seq = ++statsFetchSeq;
  try {
    const data = await api('/api/orders');
    if (seq !== statsFetchSeq) return;
    state.allOrders = Array.isArray(data) ? data : [];
    updateStats(state.allOrders);
  } catch (err) {
    /* statistik gagal dimuat, biarkan nilai lama */
  }
}

async function fetchStock() {
  const seq = ++stockFetchSeq;
  try {
    const data = await api('/api/spareparts');
    if (seq !== stockFetchSeq) return;
    state.spareparts = Array.isArray(data) ? data : [];
  } catch (err) {
    if (seq !== stockFetchSeq) return;
    state.spareparts = [];
    showToast(err.message, 'error');
  }
  renderInventory();
  populateSparepartSelect();
  populateOrderItemSelect();
}

async function refreshAll() {
  await Promise.all([fetchOrders(), loadStats(), fetchStock()]);
}

/* ============================ INVENTORY ============================ */

function renderInventory() {
  const tbody = document.getElementById('inventory-body');
  const emptyEl = document.getElementById('inventory-empty');
  const countEl = document.getElementById('inventory-count');
  if (!tbody) return;

  const activeFilter = String(state.inventoryCategory || '').trim().toLowerCase();
  const items = activeFilter
    ? state.spareparts.filter((item) => getItemCategory(item) === activeFilter)
    : state.spareparts;

  if (items.length === 0) {
    tbody.innerHTML = '';
    emptyEl.classList.remove('hidden');
    if (state.spareparts.length === 0) {
      countEl.textContent = 'Belum ada data stok oli dan sparepart.';
    } else {
      countEl.textContent = `Tidak ada item stok untuk kategori "${state.inventoryCategory}".`;
    }
    return;
  }

  emptyEl.classList.add('hidden');
  tbody.innerHTML = items
    .map((item, index) => {
      const stock = Number(item.stock) || 0;
      const low = stock <= 3;
      return `
        <tr>
          <td data-label="No" class="row-num">${index + 1}</td>
          <td data-label="Nama Item">
            <div class="inventory-name">${escapeHtml(item.name)}</div>
          </td>
          <td data-label="Kategori">
            <span class="category-badge">${escapeHtml(
              item.category ?? item.kategori ?? item.category_name ?? ''
            )}</span>
          </td>
          <td data-label="Harga">
            <span class="money">${formatRupiah(item.price)}</span>
          </td>
          <td data-label="Sisa Stok">
            <span class="stock-badge ${low ? 'stock-low' : ''}">${stock}</span>
          </td>
          <td data-label="Aksi" class="actions-cell">
            <div class="row-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-restock="${item.id}">
                + Restock
              </button>
              <button type="button" class="btn btn-ghost btn-sm" data-edit="${item.id}">
                Edit
              </button>
              <button type="button" class="btn btn-danger btn-sm" data-delete="${item.id}">
                Hapus
              </button>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  const lowCount = items.filter((item) => Number(item.stock) <= 3).length;
  const filterText = activeFilter ? ` kategori ${escapeHtml(state.inventoryCategory)}` : '';
  countEl.textContent = `Menampilkan ${items.length} item stok${filterText}${lowCount ? ` • ${lowCount} item stok menipis` : ''}.`;
}

function populateSparepartSelect() {
  const select = document.getElementById('item-sparepart');
  if (!select) return;

  const previous = select.value;
  const options = state.spareparts
    .filter((item) => item.category !== 'Jasa')
    .map((item) => {
      const stock = Number(item.stock) || 0;
      const disabled = stock <= 0 ? ' disabled' : '';
      return `<option value="${item.id}"${disabled}>${escapeHtml(item.name)} - ${formatRupiah(item.price)} [Stok: ${stock}]</option>`;
    });

  select.innerHTML = '<option value="">— Pilih item dari stok —</option>' + options.join('');

  if (previous && select.querySelector(`option[value="${previous}"]:not([disabled])`)) {
    select.value = previous;
  }
}

function getSelectedSparepart() {
  const select = document.getElementById('item-sparepart');
  if (!select || !select.value) return null;
  const id = Number(select.value);
  return state.spareparts.find((item) => Number(item.id) === id) || null;
}

/* ============================ ORDER WAREHOUSE ITEMS ============================ */

function displayCategory(item) {
  const raw = String(item.category ?? item.kategori ?? '').trim();
  const name = String(item.name ?? '').trim();
  if (raw.toLowerCase() === 'sparepart' && /^ban\b/i.test(name)) return 'Ban';
  return raw || 'Sparepart';
}

function populateOrderItemSelect() {
  const select = document.getElementById('order-item-select');
  if (!select) return;

  const previous = select.value;
  const options = state.spareparts
    .filter((item) => canonicalCategory(item.category ?? item.kategori) !== 'Jasa')
    .map((item) => {
      const stock = Number(item.stock) || 0;
      const disabled = stock <= 0 ? ' disabled' : '';
      const category = displayCategory(item);
      return `<option value="${item.id}"${disabled}>${escapeHtml(item.name)} — ${escapeHtml(
        category
      )} — ${formatRupiah(item.price)} — Stok: ${stock}</option>`;
    });

  select.innerHTML =
    '<option value="">— Pilih oli / ban / sparepart —</option>' + options.join('');

  if (previous && select.querySelector(`option[value="${previous}"]:not([disabled])`)) {
    select.value = previous;
  }
}

function updateOrderTotals() {
  const itemsTotal = state.orderItems.reduce(
    (sum, item) => sum + item.price * item.qty,
    0
  );
  const jasaInput = document.getElementById('biaya_jasa');
  const biayaJasa = Math.max(0, Number(jasaInput ? jasaInput.value : 0) || 0);

  const itemsEl = document.getElementById('order-items-total');
  const serviceEl = document.getElementById('order-service-total');
  const grandEl = document.getElementById('order-grand-total');

  if (itemsEl) itemsEl.textContent = formatRupiah(itemsTotal);
  if (serviceEl) serviceEl.textContent = formatRupiah(biayaJasa);
  if (grandEl) grandEl.textContent = formatRupiah(itemsTotal + biayaJasa);
}

function renderOrderItems() {
  const tbody = document.getElementById('order-items-body');
  const emptyEl = document.getElementById('order-items-empty');
  if (!tbody) return;

  if (state.orderItems.length === 0) {
    tbody.innerHTML = '';
    if (emptyEl) emptyEl.classList.remove('hidden');
    updateOrderTotals();
    return;
  }

  if (emptyEl) emptyEl.classList.add('hidden');

  tbody.innerHTML = state.orderItems
    .map((item) => {
      const subtotal = item.price * item.qty;
      return `
        <tr>
          <td>${escapeHtml(item.name)}</td>
          <td><span class="category-badge">${escapeHtml(item.category ?? 'Sparepart')}</span></td>
          <td class="right">${formatRupiah(item.price)}</td>
          <td class="right">
            <input class="input qty-inline" type="number" min="1" step="1"
                   max="${item.stock}" value="${item.qty}" data-order-qty="${item.sparepart_id}"
                   aria-label="Qty ${escapeHtml(item.name)}" />
          </td>
          <td class="right">${formatRupiah(subtotal)}</td>
          <td class="right">
            <button type="button" class="btn btn-danger btn-sm"
                    data-remove-order-item="${item.sparepart_id}">Hapus</button>
          </td>
        </tr>`;
    })
    .join('');

  updateOrderTotals();
}

function addOrderItem() {
  const select = document.getElementById('order-item-select');
  const qtyInput = document.getElementById('order-item-qty');
  if (!select || !qtyInput) return;

  const id = Number(select.value);
  const qty = parseInt(qtyInput.value, 10);

  if (!id) {
    showToast('Pilih barang dari stok gudang terlebih dahulu', 'error');
    return;
  }
  if (!Number.isInteger(qty) || qty <= 0) {
    showToast('Qty barang harus lebih dari 0', 'error');
    return;
  }

  const sparepart = state.spareparts.find((item) => Number(item.id) === id);
  if (!sparepart) {
    showToast('Barang tidak ditemukan pada data stok', 'error');
    return;
  }

  const stock = Number(sparepart.stock) || 0;
  if (stock <= 0) {
    showToast(`Stok "${sparepart.name}" habis`, 'error');
    return;
  }

  const existing = state.orderItems.find((item) => item.sparepart_id === id);
  const nextQty = (existing ? existing.qty : 0) + qty;

  if (nextQty > stock) {
    showToast(
      `Stok "${sparepart.name}" hanya tersisa ${stock}. Total dipilih ${nextQty}.`,
      'error'
    );
    return;
  }

  if (existing) {
    existing.qty = nextQty;
  } else {
    state.orderItems.push({
      sparepart_id: id,
      name: sparepart.name,
      category: displayCategory(sparepart),
      price: Number(sparepart.price) || 0,
      stock,
      qty,
    });
  }

  qtyInput.value = '1';
  renderOrderItems();
}

function removeOrderItem(id) {
  const numId = Number(id);
  state.orderItems = state.orderItems.filter((item) => item.sparepart_id !== numId);
  renderOrderItems();
}

function updateOrderItemQty(id, value) {
  const numId = Number(id);
  const item = state.orderItems.find((entry) => entry.sparepart_id === numId);
  if (!item) return;

  const qty = parseInt(value, 10);
  if (!Number.isInteger(qty) || qty <= 0) {
    showToast('Qty barang harus lebih dari 0', 'error');
    renderOrderItems();
    return;
  }
  if (qty > item.stock) {
    showToast(`Stok "${item.name}" hanya tersisa ${item.stock}`, 'error');
    renderOrderItems();
    return;
  }

  item.qty = qty;
  renderOrderItems();
}

function clearOrderItems() {
  state.orderItems = [];
  renderOrderItems();
}

/* ============================ ADMIN BOOKING SLOTS ============================ */

function renderAdminSlots() {
  const wrap = document.getElementById('order-slots');
  const hint = document.getElementById('order-slot-hint');
  if (!wrap) return;

  if (!state.adminSlots.length) {
    wrap.innerHTML = '';
    if (hint) {
      hint.textContent =
        'Tidak ada slot untuk tanggal ini, atau pilih tanggal booking terlebih dahulu.';
    }
    return;
  }

  wrap.innerHTML = state.adminSlots
    .map((slot) => {
      const booked = !slot.tersedia;
      const selected = slot.jam === state.adminJam;
      const classes = ['slot-btn'];
      if (selected) classes.push('selected');
      if (booked) classes.push('booked');
      return `<button type="button" class="${classes.join(' ')}" data-admin-jam="${escapeHtml(
        slot.jam
      )}"${booked ? ' disabled' : ''} role="radio" aria-checked="${
        selected ? 'true' : 'false'
      }">${escapeHtml(slot.jam)}${booked ? '<span class="slot-tag">Penuh</span>' : ''}</button>`;
    })
    .join('');

  const available = state.adminSlots.filter((slot) => slot.tersedia).length;
  if (hint) {
    hint.textContent = `${available} dari ${state.adminSlots.length} slot jam tersedia. ${
      state.adminJam ? `Dipilih: ${state.adminJam}.` : 'Belum ada jam dipilih.'
    }`;
  }
}

async function loadAdminSlots() {
  const dateInput = document.getElementById('order-booking-date');
  const tanggal = (dateInput && dateInput.value) || localDateString();
  state.adminJam = '';

  const wrap = document.getElementById('order-slots');
  const hint = document.getElementById('order-slot-hint');
  if (wrap) wrap.innerHTML = '';
  if (hint) hint.textContent = 'Memuat slot jam tersedia...';

  try {
    const data = await api(`/api/slots?tanggal=${encodeURIComponent(tanggal)}`);
    state.adminSlots = Array.isArray(data && data.slots) ? data.slots : [];
  } catch (err) {
    state.adminSlots = [];
    if (hint) hint.textContent = err.message || 'Gagal memuat slot jam.';
  }
  renderAdminSlots();
}

function resetAdminBooking() {
  state.adminJam = '';
  state.adminSlots = [];
  const dateInput = document.getElementById('order-booking-date');
  if (dateInput) dateInput.value = '';
  renderAdminSlots();
  const hint = document.getElementById('order-slot-hint');
  if (hint) {
    hint.textContent =
      'Pilih tanggal booking untuk melihat slot jam tersedia. Slot yang sudah dibooking pengguna akan terkunci.';
  }
}

function isLateOrder(order) {
  if (!order || !order.tanggal_booking || !order.jam_booking) return false;
  if (order.status === 'Dibatalkan' || order.status === 'Selesai') return false;

  const deadline = new Date(
    `${order.tanggal_booking}T${String(order.jam_booking).slice(0, 5)}:00`
  );
  if (Number.isNaN(deadline.getTime())) return false;
  deadline.setMinutes(deadline.getMinutes() + LATE_TOLERANCE_MINUTES);
  return Date.now() > deadline.getTime();
}


async function addInventoryItem(event) {
  event.preventDefault();
  const submitBtn = document.getElementById('inventory-submit');
  const form = event.target;

  const payload = {
    name: document.getElementById('inventory-name').value.trim(),
    category: document.getElementById('inventory-category').value,
    price: Number(document.getElementById('inventory-price').value),
    stock: Number(document.getElementById('inventory-stock').value),
  };

  if (!payload.name) {
    showToast('Nama item wajib diisi', 'error');
    return;
  }
  if (Number.isNaN(payload.price) || payload.price < 0) {
    showToast('Harga item tidak valid', 'error');
    return;
  }
  if (Number.isNaN(payload.stock) || payload.stock < 0) {
    showToast('Stok item tidak valid', 'error');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Menyimpan...';

  try {
    await api('/api/spareparts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    form.reset();
    showToast('Item stok berhasil ditambahkan', 'success');
    await fetchStock();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Tambah Item';
  }
}

async function restockItem(id) {
  const item = state.spareparts.find((sp) => Number(sp.id) === Number(id));
  if (!item) return;

  const input = window.prompt(`Jumlah restock untuk "${item.name}" (stok saat ini ${item.stock}):`, '5');
  if (input === null) return;

  const qty = parseInt(input, 10);
  if (Number.isNaN(qty) || qty <= 0) {
    showToast('Jumlah restock tidak valid', 'error');
    return;
  }

  try {
    await api(`/api/spareparts/${id}/restock`, {
      method: 'PUT',
      body: JSON.stringify({ qty }),
    });
    showToast(`Stok ${item.name} bertambah ${qty}`, 'success');
    await fetchStock();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openEditInventory(id) {
  const item = state.spareparts.find((sp) => Number(sp.id) === Number(id));
  if (!item) return;

  document.getElementById('edit-inventory-id').value = item.id;
  document.getElementById('edit-inventory-name').value = item.name ?? '';
  document.getElementById('edit-inventory-category').value =
    canonicalCategory(item.category ?? item.kategori) || 'Oli';
  document.getElementById('edit-inventory-price').value = Number(item.price) || 0;
  document.getElementById('edit-inventory-stock').value = Number(item.stock) || 0;
  document.getElementById('edit-modal-sub').textContent = `ID #${item.id} • ${item.name ?? ''}`;

  const overlay = document.getElementById('edit-item-modal');
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeEditInventory() {
  const overlay = document.getElementById('edit-item-modal');
  if (!overlay) return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

async function submitEditInventory(event) {
  event.preventDefault();
  const submitBtn = document.getElementById('edit-inventory-submit');
  const id = Number(document.getElementById('edit-inventory-id').value);

  const payload = {
    name: document.getElementById('edit-inventory-name').value.trim(),
    category: document.getElementById('edit-inventory-category').value,
    price: Number(document.getElementById('edit-inventory-price').value),
    stock: Number(document.getElementById('edit-inventory-stock').value),
  };

  if (!payload.name) {
    showToast('Nama item wajib diisi', 'error');
    return;
  }
  if (Number.isNaN(payload.price) || payload.price < 0) {
    showToast('Harga item tidak valid', 'error');
    return;
  }
  if (Number.isNaN(payload.stock) || payload.stock < 0) {
    showToast('Stok item tidak valid', 'error');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Menyimpan...';

  try {
    await api(`/api/spareparts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    closeEditInventory();
    showToast(`Item "${payload.name}" berhasil diperbarui`, 'success');
    await fetchStock();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Simpan Perubahan';
  }
}

async function deleteInventoryItem(id) {
  const item = state.spareparts.find((sp) => Number(sp.id) === Number(id));
  if (!item) return;

  const confirmed = window.confirm(
    `Hapus "${item.name}" dari stok? Tindakan ini tidak dapat dibatalkan.`
  );
  if (!confirmed) return;

  try {
    await api(`/api/spareparts/${id}`, { method: 'DELETE' });
    showToast(`Item "${item.name}" berhasil dihapus`, 'success');
    await fetchStock();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================ STATISTICS ============================ */

function updateStats(orders) {
  const antre = orders.filter((o) => o.status === 'Antre').length;
  const kerja = orders.filter((o) => o.status === 'Dikerjakan').length;
  const selesai = orders.filter((o) => o.status === 'Selesai').length;
  const pendapatan = orders.reduce((sum, o) => sum + (Number(o.total_biaya) || 0), 0);

  document.getElementById('stat-antre').textContent = antre;
  document.getElementById('stat-kerja').textContent = kerja;
  document.getElementById('stat-selesai').textContent = selesai;
  document.getElementById('stat-pendapatan').textContent = formatRupiah(pendapatan);
}

/* ============================ RENDER ORDERS ============================ */

function getTotalPages() {
  return Math.max(1, Math.ceil(state.orders.length / ITEMS_PER_PAGE));
}

function clampPage() {
  const totalPages = getTotalPages();
  if (state.page > totalPages) state.page = totalPages;
  if (state.page < 1) state.page = 1;
}

function getPageOrders() {
  const start = (state.page - 1) * ITEMS_PER_PAGE;
  return state.orders.slice(start, start + ITEMS_PER_PAGE);
}

function pruneSelection() {
  const validIds = new Set(
    state.orders.filter((order) => order.status === 'Selesai').map((order) => Number(order.id))
  );
  [...state.selected].forEach((id) => {
    if (!validIds.has(Number(id))) state.selected.delete(id);
  });
}

function updateBulkControls() {
  const bulkBtn = document.getElementById('bulk-delete-btn');
  if (bulkBtn) {
    bulkBtn.textContent = `Hapus Terpilih (${state.selected.size})`;
    bulkBtn.disabled = state.selected.size === 0;
  }
}

function updateSelectAllState(pageOrders) {
  const header = document.getElementById('select-all-completed');
  if (!header) return;

  const completed = pageOrders.filter((order) => order.status === 'Selesai');
  const selectedCount = completed.filter((order) => state.selected.has(Number(order.id))).length;

  header.disabled = completed.length === 0;
  header.checked = completed.length > 0 && selectedCount === completed.length;
  header.indeterminate = selectedCount > 0 && selectedCount < completed.length;
}

function buildPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }

  let start = Math.max(2, current - 1);
  let end = Math.min(total - 1, current + 1);

  if (current <= 3) {
    start = 2;
    end = 4;
  } else if (current >= total - 2) {
    start = total - 3;
    end = total - 1;
  }

  const pages = [1];
  if (start > 2) pages.push('ellipsis');
  for (let page = start; page <= end; page += 1) pages.push(page);
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

function renderPagination(startIndex, endIndex, total) {
  const el = document.getElementById('orders-pagination');
  if (!el) return;

  const totalPages = getTotalPages();
  const pageButtons = buildPageNumbers(state.page, totalPages)
    .map((page) => {
      if (page === 'ellipsis') return '<span class="page-ellipsis">…</span>';
      const active = page === state.page;
      return `<button type="button" class="page-btn${active ? ' active' : ''}" data-page="${page}"${
        active ? ' aria-current="page"' : ''
      }>${page}</button>`;
    })
    .join('');

  el.innerHTML = `
    <div class="pagination-info">Menampilkan ${startIndex + 1}–${endIndex} dari ${total} order</div>
    <div class="pagination-controls">
      <button type="button" class="page-btn" data-page="${state.page - 1}" ${
        state.page <= 1 ? 'disabled' : ''
      } aria-label="Halaman sebelumnya">‹</button>
      ${pageButtons}
      <button type="button" class="page-btn" data-page="${state.page + 1}" ${
        state.page >= totalPages ? 'disabled' : ''
      } aria-label="Halaman berikutnya">›</button>
    </div>`;
  el.classList.remove('hidden');
}

function renderOrders() {
  const tbody = document.getElementById('orders-body');
  const wrapEl = document.getElementById('table-wrap');
  const emptyEl = document.getElementById('orders-empty');
  const countEl = document.getElementById('order-count');
  const paginationEl = document.getElementById('orders-pagination');

  tbody.innerHTML = '';
  pruneSelection();

  if (state.orders.length === 0) {
    wrapEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    const emptyText = document.getElementById('orders-empty-text');
    if (state.search || state.status) {
      emptyText.textContent = 'Tidak ada order yang cocok dengan filter atau pencarian.';
    } else {
      emptyText.textContent = 'Daftarkan servis baru melalui form di atas.';
    }
    countEl.textContent = 'Tidak ada order untuk ditampilkan.';
    if (paginationEl) {
      paginationEl.classList.add('hidden');
      paginationEl.innerHTML = '';
    }
    updateSelectAllState([]);
    updateBulkControls();
    return;
  }

  wrapEl.classList.remove('hidden');
  emptyEl.classList.add('hidden');

  clampPage();

  const total = state.orders.length;
  const startIndex = (state.page - 1) * ITEMS_PER_PAGE;
  const endIndex = Math.min(startIndex + ITEMS_PER_PAGE, total);
  const pageOrders = state.orders.slice(startIndex, endIndex);

  const rows = pageOrders.map((order) => {
    const statusClass = STATUS_CLASS[order.status] || 'antre';
    const options = ['Booking', 'Antre', 'Dikerjakan', 'Selesai', 'Dibatalkan']
      .map((s) => `<option value="${s}" ${s === order.status ? 'selected' : ''}>${s}</option>`)
      .join('');
    const totalClass = Number(order.total_biaya) > 0 ? '' : 'muted';
    const subInfo =
      order.status === 'Booking' && order.booking_date
        ? `Jadwal ${formatDate(order.booking_date)}`
        : `Masuk ${formatDate(order.created_at)}`;
    const late = isLateOrder(order);
    const bookingCell =
      order.tanggal_booking && order.jam_booking
        ? `<div class="booking-cell">
             <span class="booking-time">${escapeHtml(String(order.jam_booking).slice(0, 5))}</span>
             <span class="booking-date">${escapeHtml(order.tanggal_booking)}</span>
             ${late ? '<span class="late-badge">Telat &gt; 10 Menit - Bisa Dibatalkan</span>' : ''}
           </div>`
        : '<span class="muted">-</span>';
    const cancelLateBtn = late
      ? `<button type="button" class="btn btn-danger btn-sm" data-action="cancel-late" data-id="${order.id}">
           Batalkan (Telat)
         </button>`
      : '';
    const checkbox =
      order.status === 'Selesai'
        ? `<input type="checkbox" class="order-checkbox" data-id="${order.id}"${
            state.selected.has(Number(order.id)) ? ' checked' : ''
          } aria-label="Pilih order ${escapeHtml(order.kode_tracking)} untuk dihapus" />`
        : `<input type="checkbox" class="order-checkbox" disabled
             title="Hanya order Selesai yang dapat dihapus"
             aria-label="Order ${escapeHtml(order.kode_tracking)} belum selesai" />`;

    return `
      <tr data-id="${order.id}">
        <td data-label="Pilih" class="check-col">${checkbox}</td>
        <td data-label="Kode Tracking">
          <span class="order-code">${escapeHtml(order.kode_tracking)}</span>
          <button type="button" class="copy-btn" data-action="copy"
                  data-code="${escapeHtml(order.kode_tracking)}" title="Salin kode tracking">${COPY_ICON}</button>
        </td>
        <td data-label="Pelanggan">
          <div class="customer-name">${escapeHtml(order.nama_pelanggan)}</div>
          <div class="customer-sub">${subInfo}</div>
        </td>
        <td data-label="Kendaraan">
          <span class="plat-badge">${escapeHtml(order.plat_nomor)}</span>
          <div class="customer-sub">${escapeHtml(order.tipe_motor)}</div>
        </td>
        <td data-label="KM Masuk">${formatNumber(order.km_masuk)} km</td>
        <td data-label="Keluhan">
          <div class="keluhan-cell">${order.keluhan ? escapeHtml(order.keluhan) : '-'}</div>
        </td>
        <td data-label="Booking">${bookingCell}</td>
        <td data-label="Biaya">
          <span class="money ${totalClass}">${formatRupiah(order.total_biaya)}</span>
        </td>
        <td data-label="Status">
          <select class="status-select s-${statusClass}" data-status-select="${order.id}"
                  aria-label="Ubah status servis ${escapeHtml(order.kode_tracking)}">${options}</select>
        </td>
        <td data-label="" class="actions-cell">
          <div class="row-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-action="detail" data-id="${order.id}">
              Rincian Biaya
            </button>
            <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-id="${order.id}">
              Hapus
            </button>
            ${cancelLateBtn}
          </div>
        </td>
      </tr>`;
  });

  tbody.innerHTML = rows.join('');

  const filters = [];
  if (state.status) filters.push(`status ${state.status}`);
  if (state.search) filters.push(`pencarian "${state.search}"`);
  const filterText = filters.length ? ` (${filters.join(', ')})` : '';
  countEl.textContent = `Menampilkan ${state.orders.length} order${filterText}.`;

  updateSelectAllState(pageOrders);
  updateBulkControls();
  renderPagination(startIndex, endIndex, total);
}

/* ============================ STATUS & DELETE ============================ */

async function updateStatus(id, status) {  const select = document.querySelector(`[data-status-select="${id}"]`);
  if (select) select.disabled = true;
  try {
    await api(`/api/orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    showToast(`Status diubah menjadi "${status}"`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(err.message, 'error');
    await fetchOrders();
  }
}

async function cancelLateOrder(id) {
  const order = findOrder(id);
  if (!order) return;

  const confirmed = window.confirm(
    `Batalkan booking ${order.kode_tracking} milik ${order.nama_pelanggan} karena terlambat lebih dari 10 menit? Slot jam akan kembali tersedia untuk pelanggan lain.`
  );
  if (!confirmed) return;

  try {
    await api(`/api/orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: 'Dibatalkan',
        catatan_status: 'Dibatalkan admin: terlambat lebih dari 10 menit',
      }),
    });
    showToast(`Booking ${order.kode_tracking} dibatalkan, slot jam kembali tersedia`, 'success');
    await refreshAll();
    const dateInput = document.getElementById('order-booking-date');
    if (dateInput && dateInput.value) await loadAdminSlots();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteOrder(id) {
  const order = findOrder(id);
  if (!order) return;
  const confirmed = window.confirm(
    `Hapus order ${order.kode_tracking} milik ${order.nama_pelanggan}? Semua rincian biaya juga akan terhapus.`
  );
  if (!confirmed) return;

  try {
    await api(`/api/orders/${id}`, { method: 'DELETE' });
    if (state.modalOrder && state.modalOrder.id === id) closeModal();
    showToast(`Order ${order.kode_tracking} berhasil dihapus`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function bulkDeleteSelected() {
  const ids = [...state.selected].map((id) => Number(id));
  if (ids.length === 0) {
    showToast('Pilih minimal satu order Selesai terlebih dahulu', 'info');
    return;
  }

  const confirmed = window.confirm(
    `Hapus ${ids.length} order Selesai yang dipilih? Semua rincian biaya juga akan terhapus dan tindakan ini tidak dapat dibatalkan.`
  );
  if (!confirmed) return;

  const button = document.getElementById('bulk-delete-btn');
  if (button) button.disabled = true;

  try {
    const result = await api('/api/orders/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    state.selected.clear();
    if (state.modalOrder && ids.includes(Number(state.modalOrder.id))) closeModal();
    showToast(`${result.deletedCount ?? ids.length} order berhasil dihapus`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(err.message, 'error');
    updateBulkControls();
  }
}

async function deleteAllCompleted() {
  let completed = [];
  try {
    const data = await api('/api/orders?status=Selesai');
    completed = Array.isArray(data) ? data : [];
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }

  if (completed.length === 0) {
    showToast('Tidak ada order berstatus Selesai', 'info');
    return;
  }

  const confirmed = window.confirm(
    `Hapus semua ${completed.length} order berstatus Selesai? Semua rincian biaya juga akan terhapus dan tindakan ini tidak dapat dibatalkan.`
  );
  if (!confirmed) return;

  const ids = completed.map((order) => Number(order.id));

  try {
    const result = await api('/api/orders/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    state.selected.clear();
    if (state.modalOrder && ids.includes(Number(state.modalOrder.id))) closeModal();
    showToast(`Semua ${result.deletedCount ?? ids.length} order Selesai berhasil dihapus`, 'success');
    await refreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================ MODAL ============================ */

function findOrder(id) {
  const numId = Number(id);
  return (
    state.orders.find((o) => o.id === numId) ||
    state.allOrders.find((o) => o.id === numId) ||
    null
  );
}

function upsertOrder(order) {
  ['orders', 'allOrders'].forEach((key) => {
    const list = state[key];
    const idx = list.findIndex((o) => o.id === order.id);
    if (idx >= 0) list[idx] = order;
    else list.push(order);
  });
}

function openModal(id) {
  const order = findOrder(id);
  if (!order) return;

  state.modalOrder = order;
  document.getElementById('modal-sub').textContent =
    `${order.kode_tracking}  •  ${order.nama_pelanggan}  •  ${order.plat_nomor}`;
  renderModalItems(order);
  fetchStock();

  const overlay = document.getElementById('detail-modal');
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  const overlay = document.getElementById('detail-modal');
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  state.modalOrder = null;
}

function renderModalItems(order) {
  const tbody = document.getElementById('modal-items-body');
  const emptyEl = document.getElementById('modal-items-empty');
  const items = Array.isArray(order.items) ? order.items : [];

  tbody.innerHTML = items
    .map((item) => {
      const qty = Number(item.qty) || 1;
      const subtotal = (Number(item.harga) || 0) * qty;
      return `
        <tr>
          <td>${escapeHtml(item.nama_item)}</td>
          <td class="right">${qty}</td>
          <td class="right">${formatRupiah(subtotal)}</td>
          <td class="right">
            <button type="button" class="btn btn-danger btn-sm" data-item-delete="${item.id}">Hapus</button>
          </td>
        </tr>`;
    })
    .join('');

  emptyEl.classList.toggle('hidden', items.length > 0);

  const total = items.reduce(
    (sum, item) => sum + (Number(item.harga) || 0) * (Number(item.qty) || 1),
    0
  );
  document.getElementById('modal-total').textContent = formatRupiah(total);
}

async function addItem(event) {
  event.preventDefault();
  if (!state.modalOrder) return;

  const nameInput = document.getElementById('item-name');
  const priceInput = document.getElementById('item-price');
  const qtyInput = document.getElementById('item-qty');
  const sparepartSelect = document.getElementById('item-sparepart');
  const submitBtn = document.getElementById('add-item-submit');

  const itemName = nameInput.value.trim();
  const harga = priceInput.value;
  const qty = parseInt(qtyInput.value, 10);

  if (!itemName) {
    showToast('Nama item wajib diisi', 'error');
    nameInput.focus();
    return;
  }
  if (harga === '' || Number(harga) < 0) {
    showToast('Harga item tidak valid', 'error');
    priceInput.focus();
    return;
  }
  if (Number.isNaN(qty) || qty <= 0) {
    showToast('Qty harus lebih dari 0', 'error');
    qtyInput.focus();
    return;
  }

  const sparepartId = sparepartSelect.value ? Number(sparepartSelect.value) : null;

  submitBtn.disabled = true;
  submitBtn.textContent = 'Menyimpan...';

  try {
    const updated = await api(`/api/orders/${state.modalOrder.id}/items`, {
      method: 'POST',
      body: JSON.stringify({
        item_name: itemName,
        price: Number(harga),
        qty,
        sparepart_id: sparepartId,
      }),
    });
    upsertOrder(updated);
    state.modalOrder = updated;
    renderModalItems(updated);
    renderOrders();
    updateStats(state.allOrders);
    nameInput.value = '';
    priceInput.value = '';
    qtyInput.value = '1';
    qtyInput.removeAttribute('max');
    sparepartSelect.value = '';
    await fetchStock();
    nameInput.focus();
    showToast('Item berhasil ditambahkan', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Tambah';
  }
}

async function deleteItem(itemId) {
  if (!state.modalOrder) return;
  try {
    const updated = await api(`/api/items/${itemId}`, { method: 'DELETE' });
    upsertOrder(updated);
    state.modalOrder = updated;
    renderModalItems(updated);
    renderOrders();
    updateStats(state.allOrders);
    await fetchStock();
    showToast('Item berhasil dihapus', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================ THERMAL RECEIPT ============================ */

function buildReceipt(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  const itemRows = items
    .map((item) => {
      const qty = Number(item.qty) || 1;
      const unit = Number(item.harga) || 0;
      const subtotal = unit * qty;
      return `
        <div class="receipt-item">
          <div class="receipt-item-name">${escapeHtml(item.nama_item)}</div>
          <div class="receipt-item-detail">
            <span>${qty} x ${formatRupiah(unit)}</span>
            <span>${formatRupiah(subtotal)}</span>
          </div>
        </div>`;
    })
    .join('');

  const total = items.reduce(
    (sum, item) => sum + (Number(item.harga) || 0) * (Number(item.qty) || 1),
    0
  );

  return `
    <div class="receipt">
      <div class="receipt-brand">IQGARAGE BENGKEL</div>
      <div class="receipt-divider"></div>
      <div class="receipt-meta">
        <div><span>Kode Tracking</span><span>${escapeHtml(order.kode_tracking || '-')}</span></div>
        <div><span>Tanggal</span><span>${escapeHtml(formatDate(order.created_at))}</span></div>
        <div><span>Kasir</span><span>Admin Utama</span></div>
        <div><span>Pelanggan</span><span>${escapeHtml(order.nama_pelanggan || '-')}</span></div>
        <div><span>Plat Nomor</span><span>${escapeHtml(order.plat_nomor || '-')}</span></div>
        <div><span>Tipe Motor</span><span>${escapeHtml(order.tipe_motor || '-')}</span></div>
        <div><span>KM Masuk</span><span>${formatNumber(order.km_masuk)} km</span></div>
      </div>
      <div class="receipt-divider"></div>
      <div class="receipt-items">
        ${itemRows || '<div class="receipt-empty">Belum ada item.</div>'}
      </div>
      <div class="receipt-divider"></div>
      <div class="receipt-total">
        <span>TOTAL BIAYA</span>
        <span>${formatRupiah(total)}</span>
      </div>
      <div class="receipt-meta receipt-status">
        <div><span>Status</span><span>${escapeHtml(order.status || '-')}</span></div>
      </div>
      <div class="receipt-divider"></div>
      <div class="receipt-footer">Terima kasih atas kepercayaan Anda.</div>
    </div>`;
}

function printReceipt() {
  if (!state.modalOrder) return;
  const container = document.getElementById('print-receipt');
  if (!container) return;

  container.innerHTML = buildReceipt(state.modalOrder);
  document.body.classList.add('printing-receipt');

  window.onafterprint = () => {
    document.body.classList.remove('printing-receipt');
    window.onafterprint = null;
  };

  window.print();
}

/* ============================ VEHICLE AUTOFILL ============================ */

async function checkVehicle(platInput) {
  const rawValue = platInput.value.trim();
  const plat = normalizePlat(rawValue);
  if (!plat) {
    state.lastCheckedPlat = '';
    return;
  }
  if (plat === state.lastCheckedPlat) return;
  state.lastCheckedPlat = plat;

  const namaInput = document.getElementById('nama_pelanggan');
  const tipeInput = document.getElementById('tipe_motor');
  const platField = document.getElementById('plat-field');
  const hint = document.getElementById('plat-hint');

  try {
    const vehicle = await api(`/api/vehicles/${encodeURIComponent(plat)}`);
    namaInput.value = vehicle.nama_pelanggan || namaInput.value;
    tipeInput.value = vehicle.tipe_motor || tipeInput.value;
    platField.classList.add('has-autofill');
    setTimeout(() => platField.classList.remove('has-autofill'), 2500);
    hint.textContent = `Terkonfirmasi: ${vehicle.tipe_motor} — servis terakhir di ${formatNumber(vehicle.km_masuk)} km.`;
  } catch (err) {
    hint.textContent = 'Kendaraan belum pernah terdaftar. Silakan isi data pelanggan secara manual.';
    platField.classList.remove('has-autofill');
  }
}

/* ============================ NEW ORDER FORM ============================ */

async function submitOrder(event) {
  event.preventDefault();
  const form = event.target;
  const submitBtn = document.getElementById('submit-order');

  const biayaJasa = Math.max(
    0,
    Number(document.getElementById('biaya_jasa').value) || 0
  );

  const bookingDate = document.getElementById('order-booking-date').value;
  const payload = {
    plat_nomor: document.getElementById('plat_nomor').value.trim(),
    nama_pelanggan: document.getElementById('nama_pelanggan').value.trim(),
    tipe_motor: document.getElementById('tipe_motor').value.trim(),
    km_masuk: document.getElementById('km_masuk').value,
    keluhan: document.getElementById('keluhan').value.trim(),
    biaya_jasa: biayaJasa,
    tanggal_booking: bookingDate || null,
    jam_booking: bookingDate ? state.adminJam || null : null,
    items: state.orderItems.map((item) => ({
      sparepart_id: item.sparepart_id,
      qty: item.qty,
      harga_satuan: item.price,
    })),
  };

  if (!payload.plat_nomor || !payload.nama_pelanggan || !payload.tipe_motor || payload.km_masuk === '') {
    showToast('Lengkapi plat nomor, nama, tipe motor, dan KM masuk', 'error');
    return;
  }

  if (bookingDate && !state.adminJam) {
    showToast('Pilih slot jam booking atau kosongkan tanggal booking', 'error');
    return;
  }

  const invalidItem = state.orderItems.find(
    (item) => !Number.isInteger(item.qty) || item.qty <= 0 || item.qty > item.stock
  );
  if (invalidItem) {
    showToast(
      `Qty "${invalidItem.name}" tidak valid. Stok tersedia ${invalidItem.stock}.`,
      'error'
    );
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Mendaftarkan...';

  try {
    const order = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!order || !order.id || !order.kode_tracking) {
      throw new Error('Server tidak mengembalikan data order yang tersimpan');
    }
    await refreshAll();
    form.reset();
    clearOrderItems();
    state.lastCheckedPlat = '';
    document.getElementById('plat-field').classList.remove('has-autofill');
    document.getElementById('plat-hint').textContent =
      'Pelanggan lama? Nama & tipe motor akan terisi otomatis.';
    showToast(`Servis terdaftar dengan kode ${order.kode_tracking}`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Daftarkan Servis';
  }
}

/* ============================ EVENT BINDING ============================ */

function initEvents() {
  const form = document.getElementById('order-form');
  form.addEventListener('submit', submitOrder);
  form.addEventListener('reset', () => {
    state.lastCheckedPlat = '';
    const jasaInput = document.getElementById('biaya_jasa');
    if (jasaInput) jasaInput.value = '0';
    clearOrderItems();
    resetAdminBooking();
    document.getElementById('plat-field').classList.remove('has-autofill');
    document.getElementById('plat-hint').textContent =
      'Pelanggan lama? Nama & tipe motor akan terisi otomatis.';
  });

  const platInput = document.getElementById('plat_nomor');
  platInput.addEventListener('blur', () => checkVehicle(platInput));

  const addOrderItemBtn = document.getElementById('add-order-item');
  if (addOrderItemBtn) addOrderItemBtn.addEventListener('click', addOrderItem);

  const orderBookingDate = document.getElementById('order-booking-date');
  if (orderBookingDate) {
    orderBookingDate.min = localDateString();
    orderBookingDate.addEventListener('change', loadAdminSlots);
  }

  const orderSlots = document.getElementById('order-slots');
  if (orderSlots) {
    orderSlots.addEventListener('click', (event) => {
      const button = event.target.closest('[data-admin-jam]');
      if (!button || button.disabled) return;
      state.adminJam = button.dataset.adminJam;
      renderAdminSlots();
    });
  }

  const biayaJasaInput = document.getElementById('biaya_jasa');
  if (biayaJasaInput) biayaJasaInput.addEventListener('input', updateOrderTotals);

  const orderItemsBody = document.getElementById('order-items-body');
  if (orderItemsBody) {
    orderItemsBody.addEventListener('click', (event) => {
      const button = event.target.closest('[data-remove-order-item]');
      if (!button) return;
      removeOrderItem(button.dataset.removeOrderItem);
    });

    orderItemsBody.addEventListener('change', (event) => {
      const input = event.target.closest('[data-order-qty]');
      if (!input) return;
      updateOrderItemQty(input.dataset.orderQty, input.value);
    });
  }

  renderOrderItems();

  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.search = searchInput.value.trim();
      state.page = 1;
      state.selected.clear();
      fetchOrders();
    }, 320);
  });

  document.getElementById('status-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('.filter-chip');
    if (!chip) return;
    document.querySelectorAll('.filter-chip').forEach((el) => el.classList.remove('active'));
    chip.classList.add('active');
    state.status = chip.dataset.status || '';
    state.page = 1;
    state.selected.clear();
    fetchOrders();
  });

  const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
  if (bulkDeleteBtn) bulkDeleteBtn.addEventListener('click', bulkDeleteSelected);

  const deleteCompletedBtn = document.getElementById('delete-completed-btn');
  if (deleteCompletedBtn) deleteCompletedBtn.addEventListener('click', deleteAllCompleted);

  const selectAllCompleted = document.getElementById('select-all-completed');
  if (selectAllCompleted) {
    selectAllCompleted.addEventListener('change', () => {
      getPageOrders()
        .filter((order) => order.status === 'Selesai')
        .forEach((order) => {
          const id = Number(order.id);
          if (selectAllCompleted.checked) state.selected.add(id);
          else state.selected.delete(id);
        });
      renderOrders();
    });
  }

  const paginationEl = document.getElementById('orders-pagination');
  if (paginationEl) {
    paginationEl.addEventListener('click', (event) => {
      const button = event.target.closest('.page-btn[data-page]');
      if (!button || button.disabled) return;
      const page = parseInt(button.dataset.page, 10);
      if (!Number.isFinite(page) || page < 1 || page > getTotalPages() || page === state.page) return;
      state.page = page;
      renderOrders();
      const tableWrap = document.getElementById('table-wrap');
      if (tableWrap) tableWrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const tbody = document.getElementById('orders-body');
  tbody.addEventListener('change', (event) => {
    const checkbox = event.target.closest('.order-checkbox[data-id]');
    if (checkbox) {
      const id = Number(checkbox.dataset.id);
      if (checkbox.checked) state.selected.add(id);
      else state.selected.delete(id);
      updateSelectAllState(getPageOrders());
      updateBulkControls();
      return;
    }

    const select = event.target.closest('[data-status-select]');
    if (!select) return;
    updateStatus(select.dataset.statusSelect, select.value);
  });

  tbody.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'copy') {
      copyText(button.dataset.code);
    } else if (action === 'detail') {
      openModal(button.dataset.id);
    } else if (action === 'delete') {
      deleteOrder(button.dataset.id);
    } else if (action === 'cancel-late') {
      cancelLateOrder(button.dataset.id);
    }
  });

  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('detail-modal').addEventListener('click', (event) => {
    if (event.target.id === 'detail-modal') closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.modalOrder) closeModal();
  });

  document.getElementById('add-item-form').addEventListener('submit', addItem);

  document.getElementById('modal-items-body').addEventListener('click', (event) => {
    const button = event.target.closest('[data-item-delete]');
    if (!button) return;
    deleteItem(button.dataset.itemDelete);
  });

  const inventoryForm = document.getElementById('inventory-form');
  inventoryForm.addEventListener('submit', addInventoryItem);

  const inventoryFilter = document.getElementById('inventory-filter-category');
  if (inventoryFilter) {
    inventoryFilter.addEventListener('change', () => {
      state.inventoryCategory = inventoryFilter.value;
      renderInventory();
    });
  }

  document.getElementById('inventory-body').addEventListener('click', (event) => {
    const restockBtn = event.target.closest('[data-restock]');
    if (restockBtn) {
      restockItem(restockBtn.dataset.restock);
      return;
    }

    const editBtn = event.target.closest('[data-edit]');
    if (editBtn) {
      openEditInventory(editBtn.dataset.edit);
      return;
    }

    const deleteBtn = event.target.closest('[data-delete]');
    if (deleteBtn) {
      deleteInventoryItem(deleteBtn.dataset.delete);
    }
  });

  const editInventoryForm = document.getElementById('edit-inventory-form');
  if (editInventoryForm) {
    editInventoryForm.addEventListener('submit', submitEditInventory);
  }

  const editModalClose = document.getElementById('edit-modal-close');
  if (editModalClose) editModalClose.addEventListener('click', closeEditInventory);
  const editModalCancel = document.getElementById('edit-modal-cancel');
  if (editModalCancel) editModalCancel.addEventListener('click', closeEditInventory);

  const editModal = document.getElementById('edit-item-modal');
  if (editModal) {
    editModal.addEventListener('click', (event) => {
      if (event.target.id === 'edit-item-modal') closeEditInventory();
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const overlay = document.getElementById('edit-item-modal');
    if (overlay && overlay.classList.contains('open')) closeEditInventory();
  });

  const sparepartSelect = document.getElementById('item-sparepart');
  const itemNameInput = document.getElementById('item-name');
  const itemPriceInput = document.getElementById('item-price');
  const itemQtyInput = document.getElementById('item-qty');
  let autoFilling = false;

  function clearStockLink() {
    if (autoFilling) return;
    const selected = getSelectedSparepart();
    if (!selected) return;
    const nameMatches = itemNameInput.value.trim() === selected.name;
    const priceMatches = Number(itemPriceInput.value) === Number(selected.price);
    if (!nameMatches || !priceMatches) {
      sparepartSelect.value = '';
      itemQtyInput.removeAttribute('max');
    }
  }

  sparepartSelect.addEventListener('change', () => {
    const selected = getSelectedSparepart();
    if (selected) {
      autoFilling = true;
      itemNameInput.value = selected.name;
      itemPriceInput.value = selected.price;
      itemQtyInput.value = '1';
      itemQtyInput.max = String(Math.max(1, Number(selected.stock) || 1));
      autoFilling = false;
      itemQtyInput.focus();
    } else {
      itemQtyInput.removeAttribute('max');
    }
  });

  itemNameInput.addEventListener('input', clearStockLink);
  itemPriceInput.addEventListener('input', clearStockLink);

  const printReceiptBtn = document.getElementById('print-receipt-btn');
  if (printReceiptBtn) {
    printReceiptBtn.addEventListener('click', printReceipt);
  }
}

/* ============================ UTILITY BAR ============================ */

const clockDateFormatter = new Intl.DateTimeFormat('id-ID', {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const clockTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function updateClock() {
  const el = document.getElementById('utility-clock');
  if (!el) return;
  const now = new Date();
  const datePart = clockDateFormatter.format(now);
  const timePart = clockTimeFormatter.format(now).replace(/\./g, ':');
  el.textContent = `${datePart} • ${timePart} WIB`;
}

function initUtilityBar() {
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      localStorage.removeItem('adminLoggedIn');
      window.location.href = 'login.html';
    });
  }

  const printBtn = document.getElementById('print-summary');
  if (printBtn) {
    printBtn.addEventListener('click', () => window.print());
  }

  updateClock();
  setInterval(updateClock, 1000);
}

/* ============================ ADMIN TABS ============================ */

const ADMIN_TAB_STORAGE_KEY = 'iqgarageAdminActiveTab';
const ADMIN_TAB_NAMES = ['order', 'orders', 'inventory'];

function getAdminTabButtons() {
  return Array.from(document.querySelectorAll('#admin-tabs [data-tab-target]'));
}

function refreshTabData(tab) {
  if (tab === 'orders') {
    return Promise.all([fetchOrders(), loadStats()]);
  }
  if (tab === 'inventory') {
    return fetchStock();
  }
  return fetchStock();
}

function activateAdminTab(tab, options = {}) {
  const { persist = true, refresh = false, scroll = false } = options;
  const target = ADMIN_TAB_NAMES.includes(tab) ? tab : 'order';
  const buttons = getAdminTabButtons();
  if (buttons.length === 0) return;

  buttons.forEach((button) => {
    const isActive = button.dataset.tabTarget === target;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-selected', isActive ? 'true' : 'false');
    button.tabIndex = isActive ? 0 : -1;
  });

  document.querySelectorAll('[data-tab-panel]').forEach((panel) => {
    const isActive = panel.dataset.tabPanel === target;
    panel.classList.toggle('hidden', !isActive);
  });

  if (persist) {
    try {
      localStorage.setItem(ADMIN_TAB_STORAGE_KEY, target);
    } catch (err) {
      /* penyimpanan tab tidak tersedia */
    }
  }

  if (scroll) {
    const tabsEl = document.getElementById('admin-tabs');
    if (tabsEl) {
      const top = tabsEl.getBoundingClientRect().top + window.scrollY - 12;
      if (window.scrollY > top) {
        window.scrollTo({ top, behavior: 'smooth' });
      }
    }
  }

  if (refresh) return refreshTabData(target);
  return Promise.resolve();
}

function initAdminTabs() {
  const tabsEl = document.getElementById('admin-tabs');
  if (!tabsEl) return;

  const buttons = getAdminTabButtons();
  if (buttons.length === 0) return;

  let initialTab = 'order';
  try {
    const saved = localStorage.getItem(ADMIN_TAB_STORAGE_KEY);
    if (ADMIN_TAB_NAMES.includes(saved)) initialTab = saved;
  } catch (err) {
    /* gunakan tab default */
  }
  activateAdminTab(initialTab, { persist: false, refresh: false });

  tabsEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab-target]');
    if (!button || !tabsEl.contains(button)) return;
    activateAdminTab(button.dataset.tabTarget, { persist: true, refresh: true, scroll: true });
  });

  tabsEl.addEventListener('keydown', (event) => {
    const current = event.target.closest('.admin-tab');
    if (!current || !tabsEl.contains(current)) return;
    const currentIndex = buttons.indexOf(current);
    if (currentIndex === -1) return;

    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % buttons.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = buttons.length - 1;
    if (nextIndex === -1) return;

    event.preventDefault();
    const nextButton = buttons[nextIndex];
    activateAdminTab(nextButton.dataset.tabTarget, { persist: true, refresh: true, scroll: true });
    nextButton.focus();
  });
}

/* ============================ INIT ============================ */

document.addEventListener('DOMContentLoaded', () => {
  initAdminTabs();
  initEvents();
  initUtilityBar();
  refreshAll();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshAll();
});

window.addEventListener('pageshow', (event) => {
  if (event.persisted) refreshAll();
});
