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

module.exports = [
  {
    files: ["src/**/*.js", "src/**/*.cjs", "test/**/*.js", "scripts/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module"
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ArrowFunctionExpression",
          message: "Arrow functions are prohibited. Use named function declarations."
        },
        {
          selector: "FunctionExpression[id=null]",
          message: "Anonymous function expressions are prohibited. Use named function declarations."
        },
        {
          selector: "ClassDeclaration",
          message: "The class keyword is prohibited. Use factory functions or plain objects."
        },
        {
          selector: "ClassExpression",
          message: "The class keyword is prohibited. Use factory functions or plain objects."
        },
        {
          selector: "CatchClause UnaryExpression[operator='void']",
          message: "Swallowed catch blocks using void 0 are prohibited. Log the error with a [SUBSYSTEM] tag."
        },
        {
          selector: "CallExpression[callee.property.name='bind']:not([callee.object.name=/^(stmt|verStmt|upsertFile|idStmt|insertChunk|insertSymbol)$/])",
          message: "Function.prototype.bind() is prohibited. Pass context explicitly."
        }
      ],
      "func-style": ["error", "declaration", { allowArrowFunctions: false }],
      "no-extra-bind": "error",
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }]
    }
  },
  {
    files: ["src/**/*.cjs"],
    languageOptions: {
      sourceType: "script"
    }
  },
  {
    files: ["test/**/*.js", "scripts/**/*.js"],
    rules: {
      "no-empty": "off"
    }
  }
];
