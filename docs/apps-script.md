# Publish the cookbook with Apps Script

GitHub Pages serves copies of the recipes and photos. Filters, shopping lists, and cooking steps work in a guest's browser without contacting Google. Drive keeps the original cookbook, and a private folder holds contributions waiting for review. Anyone can sign in with a verified Google account. An approved member can invite an email from **Settings → Contributor access** and share the private link with its recipient. The link expires after seven days and can be accepted once with the invited Google account. Approval is tied to that account, and an administrator can revoke it. Contributors can submit and edit their own recipes. An administrator reviews contributions before publication and maintains older recipes. Contributor sign-in lasts seven days on the same browser and survives routine Pages and Apps Script updates.

## Publish a read-only cookbook first

1. Copy the same Apps Script files into an owner-run web app and use [appsscript.readonly.json](../apps-script/appsscript.readonly.json) as its manifest. This version asks the deploying account for Drive read-only access. Select **Anyone** for the deployment. Set only `COOKBOOK_DRIVE_FOLDER_ID` and an independent `COOKBOOK_EXPORT_KEY` in Script Properties. The script checks the export key before reading the specified folder.
2. Set `COOKBOOK_APPS_SCRIPT_URL` and `COOKBOOK_EXPORT_KEY` in GitHub as described below, then deploy Pages. Browsing, photos, cooking steps, and shopping lists are available to everyone. Contributor tools stay hidden until that setup is ready.
3. Keep the existing read-only publisher available while setting up a separate contributor web app. After testing its sign-in and invite flow, set `COOKBOOK_CONTRIBUTOR_SCRIPT_URL` to that web app URL and set `COOKBOOK_ENABLE_CONTRIBUTIONS=true` in GitHub Actions variables. The Pages build continues using the original read-only publisher to get recipes and photos.

## Set up the Drive owner account

1. Use the existing cookbook folder from `googleDriveFolderId` in the repository's [config.js](../config.js). The Google account that deploys the script needs access to its recipes and photos and permission to save edits. Keep the Drive folder's access restricted to the accounts that manage it.
2. In the same account, create a private **Cookbook contributions** folder in My Drive outside the cookbook folder. Leave it unshared. Keep both folder IDs for Script Properties. For a trial, use a separate Pages preview and temporary Drive folders with copies of one older recipe and one categorized recipe, including their photos.
3. In [Google Apps Script](https://script.google.com/), create a standalone project and copy `Auth.gs`, `Code.gs`, `Drive.gs`, `Members.gs`, and `Publish.gs` from [apps-script](../apps-script/). In **Project Settings**, enable the manifest editor and copy `appsscript.json`. Deploy a **Web app** that executes as the owner with access set to **Anyone**. Authorize the project as the Drive owner and copy the deployment URL ending in `/exec`. [Apps Script web apps](https://developers.google.com/apps-script/guides/web)
4. Create a separate Google OAuth Web application for contributor sign-in. Set its audience to **External**, request only `openid`, `email`, and `profile`, and register the exact Apps Script `/exec` URL as the authorized redirect URI. Contributors grant access to their Google identity. The deployment owner authorizes Drive separately. [Google OAuth audience](https://support.google.com/cloud/answer/15549945)

## Set the project properties

In **Apps Script → Project Settings → Script properties**, add the following. Choose a secure location for the secret values and enter them directly into the relevant settings. Generate two independent 32-byte base64url values for the auth key and the export key.

```sh
node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
```

| Property | Value |
| --- | --- |
| `COOKBOOK_SCRIPT_URL` | The public Apps Script `/exec` URL. |
| `COOKBOOK_FRONTEND_URL` | The exact Pages homepage with its trailing slash, such as `https://justusvh.github.io/LeCoookBoook/`. |
| `COOKBOOK_GOOGLE_CLIENT_ID`, `COOKBOOK_GOOGLE_CLIENT_SECRET` | The contributor sign-in client ID and secret. |
| `COOKBOOK_AUTH_KEY` | The first randomly generated value. Keep it when updating the deployment so existing sign-ins stay valid. |
| `COOKBOOK_EXPORT_KEY` | The independent key used by GitHub Actions on the read-only publisher. A separate contributor project can omit it. |
| `COOKBOOK_DRIVE_FOLDER_ID`, `COOKBOOK_DRAFTS_FOLDER_ID` | The two separate Drive folder IDs. |
| `COOKBOOK_ADMIN_EMAILS`, `COOKBOOK_ADMIN_SUBJECTS` | Comma-separated bootstrap administrator Google addresses or account IDs. Everyone else needs an invitation to contribute. |
| `COOKBOOK_GITHUB_REPOSITORY`, `COOKBOOK_GITHUB_TOKEN` | Optional automatic publication after a public change. Use `Justusvh/LeCoookBoook` and a fine-grained GitHub token limited to this repository with **Actions: Read and write**. [Workflow dispatch permissions](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) |

## Publish to GitHub Pages

1. In GitHub **Settings → Secrets and variables → Actions**, set the repository variable `COOKBOOK_APPS_SCRIPT_URL` to the public `/exec` URL. Add `COOKBOOK_EXPORT_KEY` as a secret with the same value as in Apps Script. Set the optional `COOKBOOK_PRIVACY_POLICY_URL` variable to the published policy for contributor accounts. Document the identity information and private contributions that the cookbook stores. [Google OAuth branding](https://developers.google.com/identity/verification/authentication-verification)
2. With the new workflow on `main`, run **Deploy static content to Pages** in GitHub Actions. The builder keeps the deployer's credentials out of the Pages files. It exports recipe fields, creates public WebP copies of still photos with a longest side of up to 1,200 pixels, and reuses unchanged published photos. Drive keeps the originals. GIFs and animated WebP files retain their animation. The existing site stays available if the export fails.
3. Open the published site in a private browser window. Check both sample recipe layouts, the photos, filters, a shopping list, and step-by-step cooking. Sign in with an uninvited Google account and verify that it can only browse. Invite that account from Settings and use it to submit and edit a recipe. Check that the signed-out site remains unchanged until an administrator publishes it. Revoke the account in Settings and verify that an existing writer session loses edit access. Test contributor sign-in on Safari, then reopen the site after a Pages update and confirm the account is still signed in.
4. For the live site, use the existing cookbook folder and its private contributions folder, configure the production homepage and OAuth client, and run the workflow on the production repository. Compare the signed-out catalog with the existing Drive collection before sharing the URL. Keep the same Apps Script deployment URL and OAuth client when releasing a new script version.

With the optional GitHub token, approved changes request a Pages build. The workflow can also run manually, and a daily scheduled run picks up edits made directly in Drive. If publishing is delayed, guests continue using the last published recipes and photos. Apps Script and Pages have free usage limits. Guest requests go to Pages, and only sign-ins, contributions, and publication use Apps Script. [Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas) · [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
