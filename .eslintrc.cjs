var util = require('node:util');
if (typeof util.styleText !== 'function') {
  function validatePolyfillStream() {
    return true;
  }
  function polyfillStyleText(format, text) {
    return text;
  }
  polyfillStyleText.validateStream = validatePolyfillStream;
  util.styleText = polyfillStyleText;
}

module.exports = {
  env: {
    node: true,
    es2022: true,
    browser: true
  },
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module'
  },
  rules: {
    // Coding Style Rules:
    // 1. No arrow functions
    // 2. No anonymous function expressions
    // 3. No class keyword
    // 4. No swallowed catch blocks (void 0)
    // 5. No function .bind() (except SQL.js statement parameter binding)
    'no-restricted-syntax': [
      'error',
      {
        selector: 'ArrowFunctionExpression',
        message: 'Arrow functions are prohibited. Use named function declarations.'
      },
      {
        selector: 'FunctionExpression[id=null]',
        message: 'Anonymous function expressions are prohibited. Use named function declarations.'
      },
      {
        selector: 'ClassDeclaration',
        message: 'The class keyword is prohibited. Use factory functions or plain objects.'
      },
      {
        selector: 'ClassExpression',
        message: 'The class keyword is prohibited. Use factory functions or plain objects.'
      },
      {
        selector: "CatchClause UnaryExpression[operator='void']",
        message: 'Swallowed catch blocks using void 0 are prohibited. Log the error with a [SUBSYSTEM] tag.'
      },
      {
        selector: "CallExpression[callee.property.name='bind']:not([callee.object.name=/^(stmt|verStmt|upsertFile|idStmt|insertChunk|insertSymbol)$/])",
        message: 'Function.prototype.bind() is prohibited. Pass context explicitly.'
      }
    ],
    // 6. Strict traditional function declarations: function name() {}
    'func-style': ['error', 'declaration', { allowArrowFunctions: false }],
    // 7. No function .bind()
    'no-extra-bind': 'error',
    // 8. No empty catch blocks
    'no-empty': ['error', { allowEmptyCatch: false }],
    // 9. Strict unused-var errors
    'no-undef': 'off', // VS Code & browser globals are polyfilled/provided in webview
    'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }]
  },
  overrides: [
    {
      files: ['test/**/*.js', 'scripts/**/*.js'],
      rules: {
        'no-empty': 'off'
      }
    },
    {
      files: ['**/*.cjs'],
      parserOptions: {
        sourceType: 'script'
      }
    }
  ]
};
