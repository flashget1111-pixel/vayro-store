/* Admin helpers: select-all for bulk actions, and a confirm step on destructive forms. */
(function () {
  document.querySelectorAll('[data-check-all]').forEach(function (box) {
    box.addEventListener('change', function () {
      document.querySelectorAll('[data-row-check]').forEach(function (row) {
        row.checked = box.checked;
      });
    });
  });

  document.querySelectorAll('form[data-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (!window.confirm(form.getAttribute('data-confirm'))) event.preventDefault();
    });
  });
})();
