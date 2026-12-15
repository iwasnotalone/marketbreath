import js from '@eslint/js';
import globals from 'globals';

export default [{
  files: ['scripts/agent-*.mjs','contracts/**/*.mjs','evals/**/*.mjs'],
  languageOptions: {globals: globals.node},
  rules: {...js.configs.recommended.rules, 'no-control-regex':'off', 'no-unused-vars':['error',{argsIgnorePattern:'^_'}]}
},{
  files:['scripts/agent-board-view.mjs','scripts/agent-board.browser.mjs'],
  languageOptions:{globals:globals.browser}
}];
