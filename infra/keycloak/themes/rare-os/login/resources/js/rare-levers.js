// The four levers take turns on every Keycloak page — sign in, forgot password, OTP, password
// update — exactly as they do on the app's own landing page, because template.ftl is shared by
// all of them.
//
// The words are not here. They are data- attributes on the buttons in template.ftl, so the page
// carries one copy of them and this file cannot drift out of step with what is on screen.
//
// Loaded from <head> by `scripts=` in theme.properties, which the template renders without defer,
// so the body does not exist yet.
(function () {
  function start() {
    var strip = document.querySelector('.rare-levers');
    if (!strip) return;
    var buttons = Array.prototype.slice.call(strip.querySelectorAll('.rare-lever-list button'));
    var text = strip.querySelector('.rare-lever-text');
    var state = strip.querySelector('.rare-lever-state');
    if (!buttons.length || !text || !state) return;

    var at = 0;
    var timer = null;

    function show(i) {
      at = i;
      for (var n = 0; n < buttons.length; n++) {
        buttons[n].classList.toggle('active', n === i);
        buttons[n].setAttribute('aria-pressed', n === i ? 'true' : 'false');
      }
      var chosen = buttons[i];
      // Built as text nodes rather than innerHTML: the two lines are plain words and nothing from
      // an attribute should ever be parsed as markup.
      text.textContent = '';
      text.appendChild(document.createTextNode(chosen.getAttribute('data-line1') || ''));
      text.appendChild(document.createElement('br'));
      text.appendChild(document.createTextNode(chosen.getAttribute('data-line2') || ''));
      var live = chosen.getAttribute('data-state') === 'Live';
      state.textContent = live ? 'Live' : 'Coming';
      state.classList.toggle('live', live);
    }

    for (var b = 0; b < buttons.length; b++)
      (function (n) {
        buttons[n].addEventListener('click', function () {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          show(n);
        });
      })(b);

    // Text that rewrites itself needs a way to stop it (WCAG 2.2.2): clicking a lever pins it, and
    // a reader who asked for less motion is never moved at all — they keep the first lever and can
    // still click their way to any of the others.
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    timer = window.setInterval(function () {
      show((at + 1) % buttons.length);
    }, 5000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
