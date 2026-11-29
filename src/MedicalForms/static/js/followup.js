/* Follow-up visit form: prefill hemodynamics from an uploaded Doppler study. */
(function () {
    var pick = document.getElementById('fu-doppler');
    if (!pick) { return; }
    pick.addEventListener('change', function () {
        var opt = pick.options[pick.selectedIndex];
        if (!opt || !opt.value) { return; }
        ['abi', 'tbi', 'ap', 'tp'].forEach(function (key) {
            var value = opt.getAttribute('data-' + key);
            var input = document.querySelector('.fu-form input[name=' + key + ']');
            if (input && value) { input.value = value.replace('.', ','); }
        });
    });
}());
