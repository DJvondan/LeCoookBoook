function requestCookbookPublication_() {
  const properties = PropertiesService.getScriptProperties();
  const repository = properties.getProperty('COOKBOOK_GITHUB_REPOSITORY')?.trim();
  const token = properties.getProperty('COOKBOOK_GITHUB_TOKEN')?.trim();
  if (!repository || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !token) return false;
  try {
    const response = UrlFetchApp.fetch(`https://api.github.com/repos/${repository}/actions/workflows/static.yml/dispatches`, {
      method:'post', contentType:'application/json', followRedirects:false, muteHttpExceptions:true,
      headers:{Accept:'application/vnd.github+json', Authorization:`Bearer ${token}`, 'X-GitHub-Api-Version':'2026-03-10'},
      payload:JSON.stringify({ref:'main'})
    });
    return [200, 204].includes(response.getResponseCode());
  } catch { return false; }
}
