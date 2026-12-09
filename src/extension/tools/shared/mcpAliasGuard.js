// ==========================================
// MCP TOOL ALIAS COLLISION GUARD
// ==========================================

// Rebuild canonical alias and ambiguity maps deterministically across all registered tools
export function rebuildToolAliasIndex(toolsMap) {
  var aliasMap = Object.create(null);
  var ambiguousMap = Object.create(null);
  var ownersByAlias = Object.create(null);

  for (var canonicalName in toolsMap) {
    aliasMap[canonicalName] = canonicalName;
    ownersByAlias[canonicalName] = [canonicalName];
  }

  for (var name in toolsMap) {
    var descriptor = toolsMap[name];
    var aliases = (descriptor && descriptor.aliases) || [];
    for (var i = 0; i < aliases.length; i++) {
      var alias = aliases[i];
      if (!alias || alias === name) continue;
      // Never override an explicit canonical tool name with another tool's bare alias
      if (toolsMap[alias]) continue;

      if (!ownersByAlias[alias]) {
        ownersByAlias[alias] = [name];
        aliasMap[alias] = name;
      } else if (ownersByAlias[alias].indexOf(name) === -1) {
        ownersByAlias[alias].push(name);
        delete aliasMap[alias];
        ambiguousMap[alias] = ownersByAlias[alias].slice();
      }
    }
  }

  return {
    aliasMap: aliasMap,
    ambiguousMap: ambiguousMap
  };
}
