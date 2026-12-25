/* ============================================================
   IQgarage - Halaman Tracking & Booking Pelanggan
   ============================================================ */

const rupiahFormatter = new Intl.NumberFormat('id-ID');
const dateFormatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const STATUS_CLASS = {
  Booking: 'booking',
  Antre: 'antre',
  Dikerjakan: 'dikerjakan',
  Selesai: 'selesai',
};

const STATUS_INDEX = {
  Booking: 0,
  Antre: 0,
  Dikerjakan: 1,
  Selesai: 2,
};

const state = {
  oils: [],
  tires: [],
  slots: [],
  selectedJam: '',
  activeTab: 'track',
};

function localDateString(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const els = {
  form: document.getElementById('track-form'),
  input: document.getElementById('track-input'),
  submit: document.getElementById('track-submit'),
  result: document.getElementById('track-result'),
  error: document.getElementById('track-error'),
  errorTitle: document.getElementById('track-error-title'),
  errorText: document.getElementById('track-error-text'),
  bookingForm: document.getElementById('booking-form'),
  bookingSubmit: document.getElementById('booking-submit'),
  bookingDate: document.getElementById('booking-date'),
  bookingSlots: document.getElementById('booking-slots'),
  bookingSlotHint: document.getElementById('booking-slot-hint'),
  bookingOil: document.getElementById('booking-oil'),
  bookingTire: document.getElementById('booking-tire'),
  bookingError: document.getElementById('booking-error'),
  bookingSuccess: document.getElementById('booking-success'),
};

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

/* ============================ TABS ============================ */

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.portal-tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  document.getElementById('tab-track').classList.toggle('hidden', tab !== 'track');
  document.getElementById('tab-booking').classList.toggle('hidden', tab !== 'booking');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ============================ TRACKING ============================ */

function showError(title, text) {
  els.errorTitle.textContent = title;
  els.errorText.textContent = text;
  els.error.classList.remove('hidden');
  els.result.classList.add('hidden');
}

function hideError() {
  els.error.classList.add('hidden');
}

function updateStepper(status) {
  const index = STATUS_INDEX[status] ?? 0;
  const steps = document.querySelectorAll('#stepper .step');

  steps.forEach((step, i) => {
    step.classList.remove('done', 'current');
    if (status === 'Selesai') {
      step.classList.add('done');
    } else if (i < index) {
      step.classList.add('done');
    } else if (i === index) {
      step.classList.add('current');
    }
  });

  const percent = index === 0 ? 0 : index === 1 ? 50 : 100;
  document.getElementById('stepper-progress').style.width = `${percent}%`;
}

function renderResult(order) {
  document.getElementById('result-code').textContent = order.kode_tracking || '-';

  const badge = document.getElementById('result-status');
  const statusClass = STATUS_CLASS[order.status] || 'antre';
  badge.className = `badge status-${statusClass}`;
  badge.textContent = order.status || '-';

  document.getElementById('result-date').textContent = formatDate(order.created_at);
  document.getElementById('result-nama').textContent = order.nama_pelanggan || '-';
  document.getElementById('result-plat').textContent = order.plat_nomor || '-';
  document.getElementById('result-motor').textContent = order.tipe_motor || '-';
  document.getElementById('result-km').textContent = `${formatNumber(order.km_masuk)} km`;

  const nextKm = (Number(order.km_masuk) || 0) + 2000;
  document.getElementById('result-next-km').textContent = `${formatNumber(nextKm)} km`;

  updateStepper(order.status);

  const items = Array.isArray(order.items) ? order.items : [];
  const itemsWrap = document.getElementById('result-items');

  if (items.length === 0) {
    itemsWrap.innerHTML = `
      <div class="track-item-row">
        <span class="name">Belum ada rincian jasa / sparepart.</span>
        <span class="price">${formatRupiah(0)}</span>
      </div>`;
  } else {
    itemsWrap.innerHTML = items
      .map((item) => {
        const qty = Number(item.qty) || 1;
        const subtotal = (Number(item.harga) || 0) * qty;
        return `
          <div class="track-item-row">
            <span class="name">
              ${escapeHtml(item.nama_item)}
              ${qty > 1 ? `<span class="qty-note">x${qty}</span>` : ''}
            </span>
            <span class="price">${formatRupiah(subtotal)}</span>
          </div>`;
      })
      .join('');
  }

  const total = items.reduce(
    (sum, item) => sum + (Number(item.harga) || 0) * (Number(item.qty) || 1),
    0
  );
  document.getElementById('result-total').textContent = formatRupiah(total);

  hideError();
  els.result.classList.remove('hidden');
  els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function trackOrder(keyword) {
  const trimmed = String(keyword || '').trim();
  if (!trimmed) {
    showError('Kata kunci kosong', 'Masukkan kode tracking atau plat nomor kendaraan terlebih dahulu.');
    return;
  }

  els.submit.disabled = true;
  els.submit.textContent = 'Mencari...';
  hideError();

  try {
    const response = await fetch(`/api/orders/track/${encodeURIComponent(trimmed)}`, {
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }

    if (!response.ok) {
      if (response.status === 404) {
        showError(
          'Data servis tidak ditemukan',
          `Tidak ada data untuk "${trimmed}". Pastikan kode tracking atau plat nomor sudah benar.`
        );
      } else {
        showError('Terjadi kesalahan', (data && data.message) || 'Gagal mengambil data, coba lagi.');
      }
      return;
    }

    renderResult(data);
  } catch (err) {
    showError('Koneksi gagal', 'Tidak dapat menghubungi server. Periksa koneksi Anda lalu coba lagi.');
  } finally {
    els.submit.disabled = false;
    els.submit.textContent = 'Cek Status';
  }
}

/* ============================ BOOKING ============================ */

async function loadBookingStock() {
  try {
    const response = await fetch('/api/spareparts', { cache: 'no-store' });
    if (!response.ok) throw new Error('Gagal memuat stok oli dan ban');
    const data = await response.json();
    const available = Array.isArray(data)
      ? data.filter((item) => Number(item.stock) > 0)
      : [];
    state.oils = available.filter((item) => item.category === 'Oli');
    state.tires = available.filter(
      (item) => item.category === 'Sparepart' && /^ban\b/i.test(item.name)
    );
  } catch (err) {
    state.oils = [];
    state.tires = [];
  }

  els.bookingOil.innerHTML =
    '<option value="">Tanpa paket oli</option>' +
    state.oils
      .map(
        (oil) =>
          `<option value="${oil.id}">${escapeHtml(oil.name)} - ${formatRupiah(oil.price)} [Stok: ${Number(oil.stock) || 0}]</option>`
      )
      .join('');

  els.bookingTire.innerHTML =
    '<option value="">Tanpa ban</option>' +
    state.tires
      .map(
        (tire) =>
          `<option value="${tire.id}">${escapeHtml(tire.name)} - ${formatRupiah(tire.price)} [Stok: ${Number(tire.stock) || 0}]</option>`
      )
      .join('');
}

async function loadSlots() {
  const tanggal = els.bookingDate.value || localDateString();
  state.selectedJam = '';
  els.bookingSlots.innerHTML = '';
  els.bookingSlotHint.textContent = 'Memuat slot jam tersedia...';

  try {
    const response = await fetch(`/api/slots?tanggal=${encodeURIComponent(tanggal)}`, {
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }
    if (!response.ok) {
      throw new Error((data && data.message) || 'Gagal memuat slot jam');
    }
    state.slots = Array.isArray(data && data.slots) ? data.slots : [];
    renderSlots();
  } catch (err) {
    state.slots = [];
    els.bookingSlots.innerHTML = '';
    els.bookingSlotHint.textContent = err.message || 'Gagal memuat slot jam.';
  }
}

function renderSlots() {
  if (state.slots.length === 0) {
    els.bookingSlots.innerHTML =
      '<span class="slot-empty">Tidak ada slot jam untuk tanggal ini.</span>';
    els.bookingSlotHint.textContent = 'Pilih tanggal lain untuk melihat slot tersedia.';
    return;
  }

  els.bookingSlots.innerHTML = state.slots
    .map((slot) => {
      const booked = !slot.tersedia;
      const selected = slot.jam === state.selectedJam;
      const classes = ['slot-btn'];
      if (selected) classes.push('selected');
      if (booked) classes.push('booked');
      return `<button type="button" class="${classes.join(' ')}" data-jam="${escapeHtml(
        slot.jam
      )}"${booked ? ' disabled' : ''} role="radio" aria-checked="${
        selected ? 'true' : 'false'
      }">${escapeHtml(slot.jam)}${booked ? '<span class="slot-tag">Penuh</span>' : ''}</button>`;
    })
    .join('');

  const available = state.slots.filter((slot) => slot.tersedia).length;
  els.bookingSlotHint.textContent = `${available} dari ${state.slots.length} slot jam tersedia untuk tanggal ini.`;
}

function selectSlot(jam) {
  const slot = state.slots.find((entry) => entry.jam === jam);
  if (!slot || !slot.tersedia) return;
  state.selectedJam = jam;
  renderSlots();
}

function showBookingError(message) {
  els.bookingError.textContent = message;
  els.bookingError.classList.remove('hidden');
}

function hideBookingError() {
  els.bookingError.classList.add('hidden');
}

function showBookingSuccess(data, payload) {
  const oil = state.oils.find((item) => Number(item.id) === Number(payload.oil_id));
  const tire = state.tires.find((item) => Number(item.id) === Number(payload.tire_id));

  document.getElementById('booking-code').textContent =
    data.tracking_code || (data.order && data.order.kode_tracking) || '-';
  document.getElementById('success-name').textContent = payload.customer_name;
  document.getElementById('success-oil').textContent = oil
    ? `${oil.name} (${formatRupiah(oil.price)})`
    : 'Tanpa paket oli';
  document.getElementById('success-tire').textContent = tire
    ? `${tire.name} (${formatRupiah(tire.price)})`
    : 'Tanpa ban';
  document.getElementById('success-date').textContent = payload.tanggal_booking
    ? new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(
        new Date(`${payload.tanggal_booking}T00:00:00`)
      )
    : '-';
  document.getElementById('success-time').textContent = payload.jam_booking || '-';
  const total = (oil ? Number(oil.price) : 0) + (tire ? Number(tire.price) : 0);
  document.getElementById('success-total').textContent = formatRupiah(total);

  els.bookingForm.classList.add('hidden');
  els.bookingSuccess.classList.remove('hidden');
  els.bookingSuccess.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function submitBooking(event) {
  event.preventDefault();
  hideBookingError();

  const tanggalBooking = document.getElementById('booking-date').value;
  const payload = {
    customer_name: document.getElementById('booking-name').value.trim(),
    plate_number: document.getElementById('booking-plate').value.trim(),
    vehicle_type: document.getElementById('booking-motor').value.trim(),
    tanggal_booking: tanggalBooking,
    jam_booking: state.selectedJam,
    booking_date: tanggalBooking && state.selectedJam
      ? `${tanggalBooking} ${state.selectedJam}`
      : tanggalBooking,
    complaint: document.getElementById('booking-complaint').value.trim(),
    oil_id: els.bookingOil.value ? Number(els.bookingOil.value) : null,
    tire_id: els.bookingTire.value ? Number(els.bookingTire.value) : null,
  };

  if (!payload.customer_name || !payload.plate_number || !payload.vehicle_type || !payload.tanggal_booking) {
    showBookingError('Lengkapi nama pelanggan, plat nomor, tipe motor, dan jadwal kedatangan.');
    return;
  }
  if (!payload.jam_booking) {
    showBookingError('Pilih slot jam booking terlebih dahulu.');
    return;
  }

  els.bookingSubmit.disabled = true;
  els.bookingSubmit.textContent = 'Mengirim...';

  try {
    const response = await fetch('/api/bookings', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }

    if (!response.ok) {
      throw new Error((data && (data.message || data.error)) || 'Gagal membuat booking servis');
    }

    showBookingSuccess(data || {}, payload);
    els.bookingForm.reset();
    els.bookingDate.value = localDateString();
    await loadBookingStock();
    await loadSlots();
  } catch (err) {
    showBookingError(err.message || 'Gagal membuat booking servis');
  } finally {
    els.bookingSubmit.disabled = false;
    els.bookingSubmit.textContent = 'Kirim Booking';
  }
}

/* ============================ INIT ============================ */

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  trackOrder(els.input.value);
});

document.querySelectorAll('.example-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const keyword = chip.dataset.keyword;
    els.input.value = keyword;
    trackOrder(keyword);
  });
});

document.getElementById('reset-track').addEventListener('click', () => {
  els.result.classList.add('hidden');
  hideError();
  els.input.value = '';
  els.input.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

document.querySelectorAll('.portal-tab').forEach((tab) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});

const requestedTab = new URLSearchParams(window.location.search).get('tab');
if (requestedTab === 'booking' || window.location.hash === '#booking') {
  switchTab('booking');
}

els.bookingForm.addEventListener('submit', submitBooking);

els.bookingDate.addEventListener('change', () => {
  if (!els.bookingDate.value) els.bookingDate.value = localDateString();
  loadSlots();
});

els.bookingSlots.addEventListener('click', (event) => {
  const button = event.target.closest('.slot-btn[data-jam]');
  if (!button || button.disabled) return;
  selectSlot(button.dataset.jam);
});

document.getElementById('booking-again').addEventListener('click', () => {
  els.bookingSuccess.classList.add('hidden');
  els.bookingForm.classList.remove('hidden');
  hideBookingError();
  els.bookingDate.value = localDateString();
  loadSlots();
  document.getElementById('booking-name').focus();
});

loadBookingStock();

els.bookingDate.min = localDateString();
els.bookingDate.value = localDateString();
loadSlots();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    loadBookingStock();
    loadSlots();
  }
});

window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    loadBookingStock();
    loadSlots();
  }
});
