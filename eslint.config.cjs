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

var JSDOC_TAG_PATTERN = /@(?:param|returns?|typedef|type|property)\b/;

function createNoJsdocTagsRule(context) {
  var sourceCode = context.sourceCode || context.getSourceCode();
  return {
    Program: function checkProgramComments() {
      var comments = sourceCode.getAllComments();
      for (var i = 0; i < comments.length; i++) {
        var comment = comments[i];
        if (comment.type === 'Block' && comment.value.startsWith('*') && JSDOC_TAG_PATTERN.test(comment.value)) {
          context.report({
            loc: comment.loc,
            message: 'JSDoc @param/@returns/@type tags are prohibited.'
          });
        }
      }
    }
  };
}

var localPlugin = {
  rules: {
    'no-jsdoc-tags': {
      meta: {
        type: 'suggestion',
        docs: { description: 'Disallow JSDoc @param/@returns/@type tags in docblocks' },
        schema: []
      },
      create: createNoJsdocTagsRule
    }
  }
};

module.exports = [
  {
    files: ["src/**/*.js", "src/**/*.cjs", "test/**/*.js", "scripts/**/*.js"],
    plugins: {
      local: localPlugin
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module"
    },
    rules: {
      "local/no-jsdoc-tags": "error",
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
