/* Map time slider: colour the procedure's balloons and stents by the patency marked at the chosen visit. */
(function () {
    var CLASSES = ['tl-patent', 'tl-restenosis', 'tl-occlusion'];
    document.querySelectorAll('[data-timeline]').forEach(function (box) {
        var data = document.getElementById(box.getAttribute('data-timeline'));
        if (!data) { return; }
        var steps = JSON.parse(data.textContent);
        var byKey = {};
        steps.forEach(function (s) { byKey[s.key] = s.status || {}; });

        function apply(key) {
            var status = byKey[key] || {};
            box.querySelectorAll('[data-dev]').forEach(function (el) {
                CLASSES.forEach(function (c) { el.classList.remove(c); });
                var st = status[el.getAttribute('data-dev')];
                if (st) { el.classList.add('tl-' + st); }
            });
            box.querySelectorAll('.pr-tl-btn').forEach(function (b) {
                var on = b.getAttribute('data-tl') === key;
                b.classList.toggle('on', on);
                b.setAttribute('aria-pressed', String(on));
            });
        }

        box.querySelectorAll('.pr-tl-btn').forEach(function (b) {
            b.addEventListener('click', function () { apply(b.getAttribute('data-tl')); });
        });
        if (steps.length) { apply(steps[steps.length - 1].key); }
    });
}());
