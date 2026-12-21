# Le CoookBoook

Static recipe app with optional Google Drive storage and a server-managed Google sign-in mode.

Run the regression tests with `node --test` on Node.js 22 or newer. The Drive tests use a fake service and never access a Google account. GitHub Actions also runs the tests on pushes and pull requests.

Recipes are grouped by category on the dashboard and can be filtered by category. Choose a category in the editor or include it in imported recipe JSON. The starting categories are Dinner, Breakfast, Starter, Dessert, Drink, Sauce, and Bread; older recipes without a category appear under **Uncategorized**. Existing custom categories remain visible when reading older recipes.

In the recipe editor, **Card emoji → Choose emoji** opens the full picker with search, categories, and skin-tone choices. The picker and emoji data are bundled locally; **Use default** clears a custom choice. Ratings are managed on the recipe detail page, and editing a recipe preserves its existing rating.

Select **Spicy** in the editor to add a chilli to the recipe card. A cookbook administrator in server-managed mode, or the Drive folder owner in legacy mode, can mark **Human-written or tested** to show a person on the card. That marker stays with the recipe when other authors edit it.

Select one of the five stars on a recipe to save its rating. Stars fill from the left. In server-managed mode, admins can rate all shared recipes, writers can rate their own, and readers see the saved rating. The legacy direct Drive connection allows any connected viewer to rate. Arrow keys, Home, and End also select a rating. Each recipe stores the last saved rating. Connected shared recipes save the rating to Drive. Disconnected ratings and device-only recipes stay in this browser. Rating saves preserve the recipe's author, ingredients, sections, and photos. Failed saves restore the previous stars.

Use **Section (optional)** on ingredient and step rows to name components such as Sauce or Toppings, or timing groups such as Day before and Cooking. The recipe view groups ingredients with the same section title and keeps their order within that section. The cooking prep checklist groups adjacent rows with the same title, and the recipe and cooking mode follow the written order of steps. Suggestions reuse titles already entered in the recipe. Recipes without sections retain their usual layout.

In the recipe editor, select an ingredient or step to expand its fields. Select **Ingredients** or **Cooking steps** to collapse the whole section. Reorder ingredients by dragging the handle. With the handle focused, use the Up and Down keys. Prep notes can span multiple lines. The editor asks for confirmation before removing an ingredient or step.

Write cooking instructions in the multiline step field and include any heat levels or temperatures there. Set timers in minutes and seconds, such as 0 minutes and 30 seconds for a short whisk. The step shows the linked ingredient names. **Choose ingredients** includes sections and amounts, so the same ingredient can be selected separately for Sauce and Toppings. Those links stay attached when you rename or move an ingredient. Shopping totals combine compatible amounts across sections.

When a step makes something you will use later, enter its name in **Prepares (optional)**, such as Lemon sauce. Link the raw ingredients to that step. On a later step, open **Choose ingredients** and select Lemon sauce under **Prepared in earlier steps**. The recipe and Cooking mode show the component and the step that made it. Shopping uses the recipe’s ingredient rows.

In the recipe view, ingredient names stand out in the instructions. Hover over an ingredient or focus it with the keyboard to preview its steps. Select the ingredient to keep those steps highlighted, or select it again to clear the highlight. Step timers appear alongside the instructions. Temperatures use colored text and display in Celsius. Fahrenheit temperatures convert automatically, and timing phrases are blue by default in recipe and cooking text, prep notes, and editor step summaries.

Use the optional **Tags** field on an ingredient for alternate names used in instructions. For example, enter `steak, beef` for Sirloin steak. Those names highlight in recipe and cooking instructions and connect to the ingredient in the recipe view. Recipe JSON can include these alternate names in an ingredient's `tags` array.

Turn on **Requires advance prep** when a step needs to happen several hours or a day before cooking, and optionally describe the lead time, such as “Marinate overnight.” A clock badge highlights these recipes on the dashboard, and the recipe and opening cooking screen show the timing note. Turning the toggle off removes the indicator and saved timing note. Section titles alone do not turn it on. The schema version 4 import prompt asks for Celsius temperatures, written timing directions, and countdowns in `duration_seconds`. Older unversioned and version 1–3 JSON imports with its original minute timers.

Category, Cuisine, and Meat support multiple selections. Recipes can match any selected option within a filter and must match every active filter group. Choose one **Up to** limit for Time or Pot count and one **At or above** threshold for Rating. Total time displays in hours and minutes, such as **1 hr 30 min**. Pot-count options come from counts on saved recipes. Unselected filters show **(any)**. Each menu offers choices that match at least one recipe under the current search and other filters. Selected values stay visible so you can clear them.

Selecting **Vegetarian** also checks **Vegan** by default. You can then adjust either checkbox independently: Vegetarian alone shows Vegetarian recipes, and Vegan alone shows Vegan recipes. Cards and recipe details display only the saved classification (**Vegan** for Vegan recipes), while vegetarian search still includes Vegan recipes.

Manage shared categories and cuisine colors in **Settings → Cookbook** as a cookbook administrator in server-managed mode, or as the Drive folder owner in legacy mode. These settings live in the folder's `cookbook-settings.json` file. New cuisines receive a saved palette color. Connected saves check for conflicting remote changes before writing. **Your preferences** keeps theme, background appearance, default servings, and default units personal to this browser.

Enter any nonnegative whole-number pot count in the recipe editor or import. New import prompts use `cuisine`, and older JSON with `origin` still imports.

Open **Shopping list**, search by recipe name, and choose **Add**. Edit servings or use **Remove** on selected recipes. The combined ingredient checklist recalculates and saves automatically whenever you change a selection or serving count. You can also use **Add to shopping list** on a recipe to use its currently selected servings. The first click confirms **Added ✓** and keeps you on the recipe. Clicking **Added ✓** again opens the list when that recipe and its servings are already included; changing the recipe or servings makes the next click update the addition. This state is also recognized when you revisit a recipe.

Compatible quantities combine automatically. Turn on **Show quantities** to see amounts next to each ingredient and amounts from each source recipe. Quantities start hidden on the checklist and are included when you copy or print it. Shopping lists use your default units from Settings, falling back to metric for **Recipe default**: g/kg for weights and mL/L for liquids. Small dry spoon amounts stay in tsp/tbsp. Use the **Metric / Imperial** switch at the top right to change the checklist, source amounts, copied list, and printout. Your choice saves in this browser; switching units preserves checked items and leaves the shared recipes unchanged. Counts and unknown text such as "to taste" keep their meaning, and recognized weights inside package descriptions convert with the selected units. Check off items as you shop, copy the list, or print it. Your selections and checklist save in this browser, separately from the shared Google Drive recipe collection.

The ingredient catalogue keeps each ingredient's preferred measure and optional weight reference together. Known baking references come from the [King Arthur Baking ingredient weight chart](https://www.kingarthurbaking.com/learn/ingredient-weight-chart): a US cup of plain/all-purpose flour displays approximately 120 g, while a cup of stock displays approximately 237 mL. Recipe ingredients and cooking prep preserve source tsp/tbsp, including when servings change or Metric/Imperial is selected. Shopping totals made entirely from dry spoon amounts stay in spoons below ¼ US cup (4 tbsp); larger totals convert to weight only when a reliable ingredient reference exists. An explicit weight contribution keeps the combined total in weight units. Dry or unknown ingredients without a weight reference retain their volume measures, and ground pepper and whole peppercorns have separate identities. Imports preserve source spoon measures and prefer source metric amounts for larger quantities. Display conversions preserve the saved recipe quantities and the original-units option; existing recipes are not rewritten.

In **Settings → Default units**, choose **Recipe default**, **Metric**, or **Imperial**. The initial **Recipe default** keeps recipe measurements as written; Metric and Imperial apply conversions to recipe ingredients and cooking prep. The preference saves in this browser. You can still swap units on an individual recipe or change the shopping-list switch. Changing Default units resets these overrides to the new default, while preserving recipe data, serving counts, and checked shopping items.

In cooking mode, the opening checklist shows only ingredients with prep notes. **Back** from this opening screen returns to the recipe. Each step’s ingredient panel repeats any prep notes for those ingredients. On roomy screens, the current step is centered, the timer sits in the upper right, and the step ingredients are anchored in the lower left. On narrow or short screens, the panels stack. Ingredient amounts follow the selected servings and units.

Click the timer to start or pause. Use the **1 min** and **10 sec** buttons to add or subtract time. When time runs out, a chime repeats until you select **Stop alarm**, change steps, close cooking mode, or adjust the timer. **Screen awake** shows whether the browser is keeping the screen on. Hover for help or click to turn it on or off. **Finish** marks the recipe as cooked and returns to the recipe. Cooking history remains saved on this device.

In **Settings → Your preferences → Cooking text**, choose colors for instructions, ingredients, temperature, and time. The labels and example update as you make changes, and **Save Settings** remembers your light and dark colors separately in this browser. **Reset** previews the default colors for the current color mode. The **Permanent ingredients** list starts with Salt and Pepper. Add one ingredient at a time from the suggestions or enter your own name. Use the remove button on a row to take it off the list, then save to apply the highlights across recipes on this browser.

Open **Help** from the navigation for a cookbook overview and step-by-step guides to entering a recipe manually or importing one with AI.

**Save Recipe** opens the recipe view immediately and saves the submitted values in the background. You can browse while it saves. If the save needs attention, choose **Edit draft** to recover the submitted changes and photos. Home lists drafts while they are pending or need attention. Import and Settings saves also run in the background. Newer edits in those forms stay available for the next save.

## Local preview

Serve this folder with a static HTTP server on port 8000, then open `http://localhost:8000`. The shopping utility is available directly at `http://localhost:8000/#/shopping-list`. In VS Code, open the preview URL using the integrated browser or Simple Browser to keep it in an editor tab.

The bottom-left version badge identifies the loaded build. Local source shows `v0.1.0-dev`; published builds show `v0.1.<deployment-run-number>` and a short commit ID. Hover for the build time, or click the published badge to open its exact commit.

**Settings → Developer → Dev: Refresh app** fetches the latest app page, scripts, and styles, refreshes loaded local assets, and reloads the current route. It preserves Google Drive authorization, recipes, preferences, shopping lists, and cooking history. Save settings changes before refreshing. A failed refresh stays on the page with an error so you can retry.

## Deploy to GitHub Pages

This repository includes a GitHub Actions workflow at `.github/workflows/static.yml` that deploys the site on every push to `main`.

Before uploading the site, the workflow runs the Node.js tests, stamps the build version, and stages the browser files with `node scripts/stage-pages.cjs _site`. The public artifact contains only frontend scripts, styles, and assets. The version advances on each production deployment. Matching cache versions are applied to local scripts and styles. Reload an open tab to load a newer build. Workflow reruns keep their version number and use a separate attempt cache key.

### 1) Push this project to GitHub

Create a GitHub repository, then push this folder to the `main` branch.

### 2) Enable GitHub Pages

In your repository:

1. Go to **Settings → Pages**
2. Set **Source** to **GitHub Actions**

After your next push, the site will be published at:

- `https://<your-github-username>.github.io/<your-repo-name>/`

## Public cookbook with Apps Script

The [Apps Script deployment guide](docs/apps-script.md) connects the existing Drive folder to GitHub Pages. Anyone can browse the published recipes and compressed photos, use the shopping list, and cook step by step. Google sign-in is for contributions, which an administrator reviews before publication.

## Server-managed Google sign-in and Drive

With `PUBLIC_COOKBOOK=true` on the server, the shared recipes and photos load for everyone when they open the site. Visitors can browse, cook, and build shopping lists right away. **Add Recipe** prompts for Google sign-in when needed, and only approved writers and admins can save to the shared cookbook. The source Drive folder stays private.

Follow the [Google sign-in and Drive setup guide](docs/google-auth-drive.md) to configure the visitor and storage projects, deploy the backend, validate Drive operations, and test with Safari on an iPad. Set `googleAuthBackendUrl` in `config.js` only after staging succeeds. Until then, the current **Connect Drive** flow remains active.

For deployment, follow the [staging and production rollout](docs/google-auth-drive.md#staging-and-production-rollout). It includes the isolated preview build, Linux service configuration, HTTPS checks, and cutover steps.

## Legacy direct Drive setup during migration

Because this app uses Google OAuth in the browser, it must run on an HTTP(S) origin (not `file://`).

### 1) Configure OAuth client

In **Google Cloud Console → APIs & Services → Credentials**:

1. Open your OAuth 2.0 Client ID
2. Ensure client type is **Web application**
3. Add this to **Authorized JavaScript origins**:
   - `https://<your-github-username>.github.io`
   - Add `http://localhost:8000` too if you test Google sign-in in the local preview.

   Also add the exact deployed app URL to **Authorized redirect URIs**:

   - `https://<your-github-username>.github.io/<your-repo-name>/`

   The app uses the popup flow normally and falls back to this redirect when browser popup blocking prevents Google sign-in.

### 2) Configure consent screen

In **OAuth consent screen**:

- If app is in testing mode, add each family member Google account as a **Test user**
- If you want anyone to sign in without being added manually, publish the app

### 3) Enable API

In **APIs & Services → Library**, enable **Google Drive API**.

### 4) Update app config

Edit [`config.js`](./config.js):

- `googleOAuthClientId`: your OAuth Web Client ID
- `googleDriveFolderId`: the Drive folder ID to store recipes

If you want one shared family folder, share that folder with each family member account with edit access.

Select **Connect Drive** in the app before saving to the shared collection. A connected save stores recipe JSON and photos under `recipes/<category-folder>/<recipe-folder>/`. When the recipe author or cookbook owner saves a new category or name, the app moves or renames the existing folder and keeps the recipe ID, photos, and author. Loading supports both older flat layouts and the category layout. A save that says **on this device** stays in that browser. To share it, connect to Drive, open the recipe, and save it again.

The app checks ownership of the configured folder to identify the cookbook owner. Google Shared Drives use organizational ownership, so those cookbooks follow the regular recipe author permissions. Google Drive applies its file permissions to every save and delete. [Google Drive ownership](https://developers.google.com/workspace/drive/api/guides/about-files#ownership)

After the first successful connection, this browser reuses the Google access token until it expires, usually after about an hour. Select **Connect Drive** or **Reconnect Drive** to get a new token. Google can reuse consent you already granted. Automatic token renewal after expiration requires a backend that stores a refresh token. [Google OAuth for web apps](https://developers.google.com/identity/oauth2/web/guides/choose-authorization-model)

If the Google Auth Platform **Audience** is set to **External → Testing**, Drive consent expires after seven days. Publishing removes that testing limit. The full Drive scope can trigger an unverified-app warning until Google verifies the app. [Google Auth Platform audience settings](https://support.google.com/cloud/answer/15549945)

Choose **Default**, **Christmas**, or **Easter** from the visual picker in **Settings → Your preferences → Background**. The selection saves only in this browser. Until a personal choice is saved, the app uses `appBackgroundFile` in `config.js`, currently `default.png`. Built-in images live in `backgrounds/`. Default uses the bright original artwork; lower Saturation to soften its colors. A matching filename in the shared Drive `backgrounds` folder overrides the selected built-in image while connected; when it is absent, the selected built-in image remains visible.

**Visibility** (0–100%) fades the image into the theme background: 0% hides it and 100% shows it fully. **Saturation** (0–150%) runs from grayscale through original color at 100% to boosted color at 150%. Image choices and sliders preview immediately; **Save Settings** saves the selection and appearance only in this browser, and leaving Settings without saving restores the saved background. **Reset** previews the configured background plus theme defaults—100% visibility and 88% saturation in light mode or 82% in dark mode—then Save Settings keeps the reset. These controls apply to the page and cooking mode without changing image files or shared cookbook settings.

Google Drive edit access and permission for the OAuth app are separate. The configured shared-folder workflow uses Google's full `drive` scope because the app needs access to a folder and files that it did not create. The account must still be shared on the folder with edit access. In Google Auth Platform's **Data Access** page, ensure the Google Drive scope is declared for the OAuth consent screen.
