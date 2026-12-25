// Run with: node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
// Imports every feature-aligned DOM test suite so CI and local runs execute each once.
import "./gui_runtime_dom_test.mjs";
import "./gui_i18n_dom_test.mjs";
import "./gui_form_dom_test.mjs";
import "./gui_presets_dom_test.mjs";
import "./gui_extensions_dom_test.mjs";
import "./gui_setup_dom_test.mjs";
import "./gui_adapters_dom_test.mjs";
