// ==========================================
// KEYBOARD AND POINTER NAVIGATION FOR THE WORKFLOW MENU
// ==========================================
function icon(path) {
  return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
}

var plan = icon('M6 3h8M6 8h8M6 13h8M1 3l1 1 2-2M1 8l1 1 2-2M1 13h2');
var act = icon('M9 1 2 9h5l-1 6 8-9H9z');

export function picker() {
  return '<div class="cr-work-switch"><button type="button" class="cr-work-mode" value="act" aria-haspopup="menu" aria-expanded="false" aria-label="Working mode, Act">' +
    '<span>' + act + 'Act</span>' + icon('M4 6l4 4 4-4') + '</button>' +
    '<div class="cr-mode-panel cr-work-menu" role="menu" aria-label="Working mode" hidden>' +
    '<button type="button" role="menuitemradio" data-work="plan" aria-checked="false">' + plan + '<span>Plan<small>Research and propose changes without editing files.</small></span></button>' +
    '<button type="button" role="menuitemradio" data-work="act" aria-checked="true">' + act + '<span>Act<small>Use tools and make changes with your chat permissions.</small></span></button></div></div>';
}

export function display(button, mode) {
  button.value = mode;
  button.dataset.mode = mode;
  button.querySelector('span').innerHTML = mode === 'plan' ? plan + 'Plan' : act + 'Act';
  button.setAttribute('aria-label', 'Working mode, ' + (mode === 'plan' ? 'Plan' : 'Act'));
  for (var item of button.parentNode.querySelectorAll('[data-work]')) {
    item.setAttribute('aria-checked', String(item.dataset.work === mode));
  }
}

export function mount(button, request) {
  var wrap = button.parentNode;
  var menu = wrap.querySelector('.cr-work-menu');
  var items = menu.querySelectorAll('[data-work]');
  function close() {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }
  function open(index) {
    if (button.disabled) return;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    items[index].focus({ preventScroll: true });
  }
  function toggle() {
    if (menu.hidden) open(button.value === 'plan' ? 0 : 1);
    else close();
  }
  function choose(event) {
    var item = event.target.closest('[data-work]');
    if (!item || button.disabled || menu.hidden) return;
    close();
    button.focus();
    if (item.dataset.work !== button.value) request(item.dataset.work);
  }
  function leave(event) {
    if (!wrap.contains(event.relatedTarget)) close();
  }
  function key(event) {
    if (event.key === 'Tab' && !menu.hidden) {
      close();
      button.focus();
      return;
    }
    if (!['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      close();
      button.focus();
    } else if (event.key === 'Home' || event.key === 'End') open(event.key === 'Home' ? 0 : 1);
    else if (menu.hidden) open(event.key === 'ArrowDown' ? 0 : 1);
    else open(event.target === items[0] ? 1 : 0);
  }
  button.onclick = toggle;
  menu.onclick = choose;
  wrap.addEventListener('focusout', leave);
  wrap.addEventListener('keydown', key);
  return close;
}
