// ==========================================
// ENCRYPTED API KEY SECRETS REPOSITORY
// ==========================================

// Read an API key from VS Code encrypted secrets storage
export async function getSecretApiKey(context, provider) {
  if (!context || !context.secrets || typeof context.secrets.get !== 'function') {
    return '';
  }
  if (provider) {
    return await context.secrets.get('coderun.apiKey.' + provider);
  }
  return await context.secrets.get('coderun.apiKey');
}

// Store an API key in VS Code encrypted secrets storage
export async function setSecretApiKey(context, key, provider) {
  if (!context || !context.secrets || typeof context.secrets.store !== 'function') {
    return false;
  }
  if (provider) {
    await context.secrets.store('coderun.apiKey.' + provider, key);
  } else {
    await context.secrets.store('coderun.apiKey', key);
  }
  return true;
}

// Delete an API key from VS Code encrypted secrets storage
export async function deleteSecretApiKey(context, provider) {
  if (!context || !context.secrets || typeof context.secrets.delete !== 'function') {
    return false;
  }
  if (provider) {
    await context.secrets.delete('coderun.apiKey.' + provider);
  } else {
    await context.secrets.delete('coderun.apiKey');
  }
  return true;
}
