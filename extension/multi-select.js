'use strict';
(function (root) {
  function create(options) {
    var values = [], choices = Array.from(new Set(options.choices || [])).filter(function (value) { return !/不限/.test(value); });
    var element = document.createElement('details'); element.className = 'multi-select'; element.id = options.id;
    var summary = document.createElement('summary'); summary.setAttribute('aria-label', options.label + '（可多选）');
    var caption = document.createElement('span'); caption.className = 'multi-select-value'; summary.appendChild(caption);
    var badge = document.createElement('span'); badge.className = 'multi-select-badge'; badge.textContent = '可多选'; summary.appendChild(badge);
    var panel = document.createElement('div'); panel.className = 'multi-select-panel';
    var search;
    if (options.searchable) { search = document.createElement('input'); search.type = 'search'; search.placeholder = '输入城市名称筛选'; search.setAttribute('aria-label', '筛选' + options.label); panel.appendChild(search); }
    var list = document.createElement('div'); list.className = 'multi-select-options'; list.setAttribute('role', 'group'); list.setAttribute('aria-label', options.label);
    var hint = document.createElement('p'); hint.className = 'hint'; hint.setAttribute('role', 'status');
    panel.append(list, hint); element.append(summary, panel);
    function normalize(input) { return Array.from(new Set((Array.isArray(input) ? input : String(input || '').split(/[,，;；、\n]+/)).map(function (value) { return String(value).trim(); }).filter(function (value) { return value && !/不限/.test(value); }))); }
    function render() {
      caption.textContent = values.length ? values.join('、') : options.emptyText || '不限';
      hint.textContent = options.max ? '已选 ' + values.length + ' 个，最多 ' + options.max + ' 个；再次点击可取消。' : '同一项满足任一选择即可；再次点击可取消。';
      list.textContent = '';
      function option(value, labelText) {
        var label = document.createElement('label'); label.className = 'multi-select-option';
        var input = document.createElement('input'); input.type = 'checkbox'; input.value = value; input.checked = value ? values.includes(value) : !values.length;
        var text = document.createElement('span'); text.textContent = labelText; label.append(input, text);
        input.addEventListener('change', function () {
          if (!value) values = [];
          else if (input.checked) {
            if (options.max && values.length >= options.max) { input.checked = false; hint.textContent = '最多选择 ' + options.max + ' 个，请先取消一个城市。'; return; }
            values.push(value);
          } else values = values.filter(function (item) { return item !== value; });
          render(); if (options.onChange) options.onChange(values.slice());
        });
        list.appendChild(label);
      }
      option('', options.emptyText || '不限');
      Array.from(new Set(choices.concat(values))).filter(function (value) { return !search || !search.value || value.includes(search.value.trim()); }).forEach(function (value) { option(value, value); });
    }
    if (search) search.addEventListener('input', render);
    element.addEventListener('keydown', function (event) { if (event.key === 'Escape') { element.open = false; summary.focus(); } });
    function setValues(input) { values = normalize(input); render(); }
    setValues(options.values || []);
    return { element: element, values: function () { return values.slice(); }, setValues: setValues };
  }
  root.MultiSelect = { create: create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
