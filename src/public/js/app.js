(function () {
  'use strict';

  var csrf = document.querySelector('meta[name="csrf-token"]');
  function token() {
    var input = document.querySelector('input[name="_csrf"]');
    return csrf ? csrf.content : (input ? input.value : '');
  }

  /* theme toggle */
  document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var current = document.documentElement.getAttribute('data-theme');
      var next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('vayro-theme', next); } catch (e) {}
    });
  });

  /* mobile nav */
  var menuBtn = document.querySelector('[data-menu-toggle]');
  var nav = document.querySelector('[data-nav]');
  if (menuBtn && nav) {
    menuBtn.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  /* flash dismiss */
  document.querySelectorAll('[data-dismiss]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var alert = btn.closest('.alert');
      if (alert) alert.remove();
    });
  });

  /* auto-submit selects (sort) */
  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { el.form.submit(); });
  });

  /* confirm destructive forms */
  document.querySelectorAll('form[data-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (!window.confirm(form.getAttribute('data-confirm'))) e.preventDefault();
    });
  });

  /* jump to size chart */
  document.querySelectorAll('[data-open-sizes]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.getElementById('sizes');
      if (!target) return;
      if (target.parentElement && target.parentElement.tagName === 'DETAILS') target.parentElement.open = true;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  /* product gallery */
  var mainImage = document.getElementById('gallery-main');
  document.querySelectorAll('[data-gallery-thumb]').forEach(function (thumb) {
    thumb.addEventListener('click', function () {
      if (!mainImage) return;
      mainImage.src = thumb.getAttribute('data-src');
      document.querySelectorAll('[data-gallery-thumb]').forEach(function (t) {
        t.classList.remove('is-active');
      });
      thumb.classList.add('is-active');
    });
  });

  /* product variant picker */
  var addForm = document.querySelector('[data-add-form]');
  if (addForm) {
    var variantInput = addForm.querySelector('[data-variant-input]');
    var stockHint = document.querySelector('[data-stock-hint]');
    var colorLabel = document.querySelector('[data-color-label]');
    var colorButtons = document.querySelectorAll('[data-color]');
    var sizeGroups = document.querySelectorAll('[data-size-group]');
    var addBtn = document.querySelector('[data-add-btn]');
    var qtyInput = addForm.querySelector('input[name="quantity"]');

    function activeColor() {
      var active = document.querySelector('[data-color].is-active');
      return active ? active.getAttribute('data-color') : null;
    }

    function selectSize(btn) {
      if (!btn || btn.disabled) return;
      addForm.querySelectorAll('[data-variant-id]').forEach(function (b) {
        b.classList.remove('is-active');
      });
      btn.classList.add('is-active');
      variantInput.value = btn.getAttribute('data-variant-id');
      var stock = parseInt(btn.getAttribute('data-stock'), 10) || 0;
      if (stockHint) {
        stockHint.textContent = stock <= 3 ? 'آخر ' + stock + ' قطع بس' : 'متاح (' + stock + ' قطعة)';
        stockHint.classList.toggle('is-low', stock <= 3);
      }
      if (qtyInput) qtyInput.max = String(Math.max(1, Math.min(stock, 20)));
    }

    colorButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        colorButtons.forEach(function (b) {
          b.classList.remove('is-active');
          b.setAttribute('aria-checked', 'false');
        });
        btn.classList.add('is-active');
        btn.setAttribute('aria-checked', 'true');
        var slug = btn.getAttribute('data-color');
        if (colorLabel) colorLabel.textContent = btn.getAttribute('data-color-name');
        sizeGroups.forEach(function (group) {
          group.hidden = group.getAttribute('data-size-group') !== slug;
        });
        variantInput.value = '';
        if (stockHint) { stockHint.textContent = 'اختار المقاس'; stockHint.classList.remove('is-low'); }
        addForm.querySelectorAll('[data-variant-id]').forEach(function (b) { b.classList.remove('is-active'); });
        var first = document.querySelector('[data-size-group="' + slug + '"] [data-variant-id]:not([disabled])');
        if (first) selectSize(first);
      });
    });

    document.querySelectorAll('[data-variant-id]').forEach(function (btn) {
      btn.addEventListener('click', function () { selectSize(btn); });
    });

    /* preselect the first available size of the first colour */
    var initial = document.querySelector('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
    if (initial) selectSize(initial);

    /* qty steppers */
    addForm.querySelectorAll('[data-qty-up], [data-qty-down]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = btn.parentElement.querySelector('input');
        var value = parseInt(input.value, 10) || 1;
        var max = parseInt(input.max, 10) || 20;
        value = btn.hasAttribute('data-qty-up') ? Math.min(max, value + 1) : Math.max(1, value - 1);
        input.value = String(value);
      });
    });

    addForm.addEventListener('submit', function (e) {
      if (!variantInput.value) {
        e.preventDefault();
        if (stockHint) {
          stockHint.textContent = 'اختار المقاس الأول';
          stockHint.classList.add('is-low');
        }
        return;
      }
      if (addBtn) {
        addBtn.disabled = true;
        addBtn.textContent = 'بيتضاف...';
        setTimeout(function () { addBtn.disabled = false; addBtn.textContent = 'ضيفه للسلة'; }, 1200);
      }
    });
  }

  /* payment method choice + manual transfer panel */
  var payMethods = document.querySelectorAll('[data-pay-method]');
  var transferPanel = document.querySelector('[data-transfer-panel]');
  if (payMethods.length && transferPanel) {
    var syncPayment = function () {
      var selected = document.querySelector('[data-pay-method]:checked');
      var method = selected ? selected.value : 'cod';
      document.querySelectorAll('.pay-option').forEach(function (option) {
        option.classList.toggle('is-selected', Boolean(selected) && option.contains(selected));
      });
      var submit = document.querySelector('[data-checkout-submit]');
      if (submit) submit.textContent = method === 'cod' ? 'سجّل الطلب (دفع عند الاستلام)' : 'سجّل الطلب للمراجعة';
      if (method === 'cod') { transferPanel.hidden = true; return; }
      transferPanel.hidden = false;
      var label = transferPanel.querySelector('[data-dest-label]');
      var value = transferPanel.querySelector('[data-dest-value]');
      var name = transferPanel.querySelector('[data-dest-name]');
      var note = transferPanel.querySelector('[data-dest-note]');
      if (label) label.textContent = selected.getAttribute('data-dest-label') || '';
      if (value) value.textContent = selected.getAttribute('data-dest-value') || '';
      if (name) name.textContent = selected.getAttribute('data-dest-name') || '';
      if (note) note.textContent = selected.getAttribute('data-dest-note') || '';
    };
    payMethods.forEach(function (input) { input.addEventListener('change', syncPayment); });
    syncPayment();
  }

  /* checkout shipping estimate */
  var zoneSelect = document.querySelector('[data-zone-select]');
  if (zoneSelect) {
    var shippingLine = document.querySelector('[data-shipping-line]');
    var totalLine = document.querySelector('[data-total-line]');
    var transferAmount = document.querySelector('[data-transfer-amount]');

    function money(piasters) {
      var value = piasters / 100;
      var text = value % 1 === 0 ? String(value) : value.toFixed(2);
      return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' ج.م';
    }

    function syncShipping() {
      var option = zoneSelect.options[zoneSelect.selectedIndex];
      if (!option || !option.value) {
        if (shippingLine) shippingLine.textContent = 'اختار المحافظة';
        if (totalLine) totalLine.textContent = 'اختار المحافظة';
        if (transferAmount) transferAmount.textContent = 'اختار المحافظة لحساب الإجمالي';
        return;
      }
      var cost = parseInt(option.getAttribute('data-cost'), 10) || 0;
      var freeOver = parseInt(option.getAttribute('data-free-over'), 10) || 0;
      var subtotalEl = document.querySelector('[data-subtotal-value]');
      var subtotalValue = subtotalEl ? parseInt(subtotalEl.getAttribute('data-value'), 10) : 0;
      var shipping = freeOver && subtotalValue >= freeOver ? 0 : cost;
      if (shippingLine) shippingLine.textContent = shipping === 0 ? 'مجاني' : money(shipping);
      var baseEl = document.querySelector('[data-base-total]');
      var base = baseEl ? parseInt(baseEl.getAttribute('data-value'), 10) : 0;
      if (totalLine) totalLine.textContent = money(base + shipping);
      if (transferAmount) transferAmount.textContent = money(base + shipping);
    }
    zoneSelect.addEventListener('change', syncShipping);
    syncShipping();
  }
})();

document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-print]');
  if (b) window.print();
});
