const RecipeImport = (() => {
  const stages = ["prep", "cook", "finish"];
  const heatLevels = ["none", "low", "medium", "high"];
  const schemaVersion = 4;
  const identifierPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const example = {
    schema_version: schemaVersion,
    title: "Lemon Chickpeas with Rice",
    category: "Dinner",
    cuisine: "Mediterranean",
    cook_time: 30,
    servings: 2,
    rating: 4,
    meat_type: "Vegan",
    pot_count: 2,
    spicy: false,
    imageEmoji: "🍋",
    advance_prep: false,
    ingredients: [
      {name: "Rice", quantity: "150 g", prep: "Rinse under cold water.", section: "Rice"},
      {name: "Water", quantity: "300 mL", section: "Rice"},
      {name: "Onion", quantity: "1", prep: "Finely dice.", section: "Chickpeas"},
      {name: "Chickpeas", quantity: "1 can (400 g)", prep: "Drain and rinse.", section: "Chickpeas", tags: ["garbanzo beans"]},
      {name: "Olive oil", quantity: "1 tbsp", section: "Chickpeas"},
      {name: "Lemon", quantity: "1", prep: "Juice the lemon.", section: "Chickpeas"}
    ],
    steps: [
      {section: "Cooking", stage: "prep", action: "Preheat the oven to 200°C conventional or 180°C fan.", ingredient_ids: [], duration_seconds: 0},
      {section: "Cooking", stage: "cook", action: "Bring the rice and water to a boil, then cover and simmer on low for about 15 minutes. Move on to the chickpeas while the rice cooks.", ingredient_ids: ["rice", "water"], duration_seconds: 0},
      {section: "Cooking", stage: "cook", action: "Warm the olive oil in an ovenproof skillet over medium heat for 30 seconds.", ingredient_ids: ["olive-oil"], duration_seconds: 30},
      {section: "Cooking", stage: "cook", action: "Sauté the onion in the olive oil over medium heat until softened, then stir in the garbanzo beans.", ingredient_ids: ["olive-oil", "onion", "chickpeas"], produces: {id: "chickpea-mixture", name: "Chickpea mixture"}, duration_seconds: 0},
      {section: "Cooking", stage: "cook", action: "Transfer the skillet to the oven and roast the chickpea mixture for 15–18 minutes until crisp. Check that the rice is tender before plating.", ingredient_ids: ["rice"], prepared_ids: ["chickpea-mixture"], duration_seconds: 0},
      {section: "Serving", stage: "finish", action: "Fluff the cooked rice, spoon the roasted chickpea mixture over it, and finish with lemon juice.", ingredient_ids: ["rice", "lemon"], prepared_ids: ["chickpea-mixture"], duration_seconds: 0}
    ]
  };
  function getPrompt() {
    const fence = "```";
    const categories=CookbookSettings.categories();
    const category=categories.includes("Dinner")?"Dinner":categories.find(name=>name!=="Uncategorized")||"Uncategorized";
    const sample={...example,category};
    return `Transcribe the recipe I provide into one JSON object for Le CoookBoook. I may provide recipe website links, text, photos, screenshots, or a mix of these. Apply only changes I explicitly request. If an essential ingredient, amount, or instruction is unreadable, missing, or conflicting, ask me to clarify before generating the JSON. When you have the details, return exactly one fenced code block labeled json containing a valid JSON object with double quotes. The user will use the code block's Copy button to import it. Do not wrap the object in quotation marks, serialize it as a JSON string, or add Markdown escaping or HTML entities. Use normal JSON escapes inside string values when needed. Do not add commentary, comments, or any text outside the code block.

Source fidelity
- Include every ingredient explicitly named in the recipe's ingredient list or method, subject to my explicit changes. Never add, infer, substitute, or replace ingredients on your own. This applies to every field, including prep notes and step instructions. Salt, pepper, oil, water, garnishes, and sides are included only when the recipe explicitly calls for them as ingredients. Keep water used only for rinsing or similar prep in the relevant instruction.
- Preserve the ingredient's exact identity, including significant qualifiers like "unsalted" or "self-rising". Preserve source amounts, optional ingredients, and explicit either/or choices in the recipe itself. For an explicitly unmeasured ingredient, keep the source's wording, such as "to taste" or "as needed", or use an empty quantity string if the recipe supplies no amount for it. Never guess a quantity. Keep the recipe's ingredients and instructions in their source order. The examples below show the format only. Never copy example ingredients, amounts, or instructions into the imported recipe.
- For a website link, use the specific recipe card's ingredient list, quantities, servings, and method. Use recipe notes only to clarify directions already present in the recipe. Ignore suggested substitutions, variations, serving suggestions, ads, comments, and other recipes unless I explicitly ask to use them. If you cannot open the link or the full card is missing, ask me to paste the ingredient list and method or attach screenshots. Do not invent missing details from the URL or page title.

Fields
- schema_version: ${schemaVersion}.
- title: a nonempty string for the recipe name.
- category: exactly one of ${categories.map(name=>JSON.stringify(name)).join(", ")}. Choose the best fit, or "Uncategorized" when it is unclear.
- cuisine: the full English name of the country or region whose cuisine the recipe represents, such as "United States", "South Korea", or "Mediterranean". Use standard capitalization and country names, including "United States" for USA, US, and United States of America. Use "Unspecified" if the cuisine is unknown.
- cook_time: total elapsed minutes as a positive integer, including prep and resting. Account for work done in parallel. Use 90 for 1 hour 30 minutes.
- servings: optional positive whole number. Use the number of people the amounts in the source recipe serve. Omit it if the source doesn't say how many people it serves.
- rating: integer from 1 to 5. Use 3 if no rating is supplied.
- meat_type: one of ${Forms.meatTypes.join(", ")}.
- spicy: optional boolean. Set true if the source describes the dish as spicy. Set false if the source describes the flavor as mild. Omit the field when the spice level is unclear.
- pot_count: a nonnegative whole number. Count the pots and pans needed for the source method. Use 0 if no pots or pans are needed.
- imageEmoji: optional string containing one emoji. Leave out id and image_paths. The app creates an ID and lets the user attach photos before saving.
- advance_prep: a boolean. Set true only when the source requires work several hours or a day before cooking, such as an overnight marinade or dough rest. Otherwise use false. A section title alone does not imply advance prep.
- advance_prep_note: optional string describing the source's required lead time and task, for example "Marinate overnight" or "Chill at least 4 hours before cooking". Include a nonblank note only with advance_prep true. Do not invent a waiting time or convert a required advance task into an optional suggestion.
- ingredients: a nonempty array of objects with name (a nonempty string), quantity (a string with the source amount or measurement description, or an empty string for an explicitly unmeasured ingredient), optional section (the source component title), and optional prep (source preparation or optional-use notes). Keep the ingredient identity in name and put its preparation in prep only if the source calls for it. If the recipe marks the ingredient optional, say so in prep and retain that qualification in any step that uses it. Leave section out for an unsectioned recipe. Each row's step ID is its lowercase name with runs of characters outside a-z and 0-9 replaced by hyphens, with hyphens removed from the ends. If that ID is empty or would duplicate another row, add a unique explicit id using lowercase letters, digits, and single separating hyphens. When an ingredient has separate amounts in different sections, retain those rows with unique explicit IDs instead of losing their component assignments.
- Ingredient objects can include optional tags as an array of alternate names for highlighting in instructions. Use wording from the source or a common alias for the same ingredient, such as ["steak", "beef"] for "Sirloin steak". Leave tags out when the ingredient has no useful alternate wording. Use the ingredient ID in ingredient_ids.
- steps: an array in execution order, or [] if the prep checklist covers the entire recipe. Each step has optional section (a short title such as "Day before", "Cooking", or "Assembly"), optional stage ("prep", "cook", or "finish"), action (one clear, complete instruction), ingredient_ids (an array of matching ingredient IDs, or [] if none), and duration_seconds (the exact timer in nonnegative whole seconds, with 0 when there is no useful single countdown). Use 30 for a 30-second whisk and 300 for a 5-minute simmer. Include any heat level, oven temperature, or appliance power from the recipe in action. Within each contiguous section, stage labels appear in the order prep, cook, finish. Stages may restart when the section changes. Omit a stage label if it would require changing the source order.
- When a step makes a sauce, dressing, or other component that a later step uses, give the making step an optional produces object with id and name. Use a short name consistent with the source and an ID unique among the prepared components, using lowercase letters, digits, and separating hyphens. Link the ingredients used to make it in that step's ingredient_ids. In each later step that uses the component, mention its name in the action and add its ID to prepared_ids. List only ingredients used directly in that later step in ingredient_ids. Do not repeat the component's ingredients unless the step adds more of them separately. Omit prepared_ids where unused and keep prepared components out of the ingredients array.

Temperatures and timing
- Write all temperatures in °C in step instructions, ingredient prep and advance prep notes. Use source Celsius values when supplied. If the source gives conventional and fan settings, keep both with their labels, such as "200°C conventional or 180°C fan". Convert Fahrenheit-only values to the nearest whole °C, for example 350°F becomes 177°C.
- Keep concrete times and ranges in natural text even when the step has a timer. For example, write "Whisk for 30 seconds" and set duration_seconds to 30. Write "Roast for 15–18 minutes until crisp" and use duration_seconds 0 when the range has no single countdown.

Recipe quantities
- Preserve source teaspoon and tablespoon amounts as tsp and tbsp for both solids and liquids, including small amounts of spices, baking powder, and oil. For example, keep "1/2 tsp black pepper" and "1 tbsp olive oil" rather than replacing them with grams or mL. Do not invent spoon equivalents when the source supplies only a weight or metric volume.
- For larger measurements, write measured solids in g or kg (for example flour, sugar, rice, or butter) and liquids in mL or L (for example stock, water, milk, or oil) when the conversion is known. Use one quantity rather than conflicting alternatives. Preserve useful counts such as eggs, onions, cloves, cans, and pinches, and keep "to taste" when appropriate. Keep package counts with metric contents, for example "1 can (400 g)" or "1 bottle (500 mL)".
- Prefer metric weights or volumes supplied by the source recipe for larger measurements over recalculating its cup measures. Converting a solid from volume to weight requires an ingredient-specific weight equivalent or density, including relevant details such as packed, sifted, or chopped. A cup is a volume, not a weight; do not use water's density for flour or other solids.
- For an explicitly US cup, 1 cup of plain/all-purpose flour is approximately 120 g when that ingredient equivalence applies, while 1 cup of stock is approximately 237 mL (240 mL is a reasonable kitchen rounding). These are different kinds of measurements. Never convert 1 cup of flour to 237 g or 237 mL, and never apply the flour example to every ingredient. If the source provides its own flour weight, use that weight instead.
- Respect the source's cup and spoon convention; do not assume every cup is 250 mL. Use known, ingredient-specific equivalents for larger solid measurements and the correct volume conversion for larger liquid measurements. If the ingredient's identity, form, or weight equivalent is unknown, retain its original cup or spoon measurement instead of inventing a conversion or expressing a dry ingredient as mL. A missing conversion alone does not require clarification; ask when an ingredient, amount, or instruction itself is unreadable, missing, or ambiguous.
- Use these same quantities in prep notes and step instructions whenever they mention a measured quantity, including preserved tsp and tbsp. Do not leave a conflicting amount in an instruction after converting the ingredient list.

How to order the steps
1. Prep: The app automatically starts with a checklist of only ingredients with nonblank prep notes, including their amounts. Put source directions for simple prep in this checklist only when they can happen before the recipe's steps without changing the order. Keep any prep that depends on timing, another step, or a split quantity at its original place in the instructions. Use a step section such as "Day before" for advance tasks, set advance_prep true, and summarize the source lead time in advance_prep_note. For waits of several hours or overnight, retain the lead time in the action and advance note even when no long timer is useful.
2. Cook: Follow the source's sequence and timing. Include preheating, resting, doneness checks, or parallel tasks only when the source directs them. Put each timer on the step where its countdown starts. Skip this stage for a no-cook recipe.
3. Finish: Include only the source's assembly, finishing, and serving instructions. Skip any stage with no work.

Before responding, check every ingredient row, prep note, and step against the source. Remove anything unsupported by the recipe or my explicit changes and check that all stated ingredients are accounted for.

Example:
${fence}json
${JSON.stringify(sample, null, 2)}
${fence}

Recipe to convert:
[Add a recipe website URL, paste the recipe text, and/or attach photos or screenshots.]`;
  }

  function requiredText(value, field) {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`${field} must be a nonempty string.`);
    }
    return value.trim();
  }

  function optionalText(value, field, singleLine=false) {
    if(value === undefined) return "";
    if(typeof value !== "string") throw new Error(`${field} must be a string when provided.`);
    return singleLine ? value.trim().replace(/\s+/g," ") : value.trim();
  }

  function integer(value, field, min, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      const range = max === Number.MAX_SAFE_INTEGER ? `${min} or greater` : `from ${min} to ${max}`;
      throw new Error(`${field} must be a whole number ${range}.`);
    }
    return value;
  }

  // Repair copied formatting only outside JSON strings, preserving recipe text.
  function cleanCopiedJSON(source) {
    let text = source;
    if (text.startsWith('"') && text.endsWith('"')) {
      const inner = text.slice(1, -1).trim();
      if (/^\\*\{/.test(inner) && /\}\\*$/.test(inner)) text = inner;
    }
    const whitespaceEntity = /^(?:&#(?:x0*(?:20|a0|9|a|d)|0*(?:32|160|9|10|13));|&nbsp;)/i;
    let result = "";
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (inString) {
        result += character;
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
      } else if (character === "\\") {
        let next = index + 1;
        while (text[next] === "\\") next++;
        if (/[\s{}\[\],:]/.test(text[next] || "") || (text[next] === "&" && whitespaceEntity.test(text.slice(next)))) {
          index = next - 1;
          continue;
        }
      } else if (character === "&") {
        const entity = whitespaceEntity.exec(text.slice(index));
        if (entity) {
          result += " ";
          index += entity[0].length - 1;
          continue;
        }
      } else if (/\s/.test(character) && !/[ \t\r\n]/.test(character)) {
        result += " ";
        continue;
      }
      result += character;
    }
    return result.trim();
  }

  function readCopiedJSON(source) {
    let text = source.trim();
    // Bound repeated wrappers/encoding; every accepted result still needs validation.
    for (let attempt = 0; attempt < 6; attempt++) {
      const fenced = /^\x60{3}(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(text);
      if (fenced) text = fenced[1].trim();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const cleaned = cleanCopiedJSON(text);
        if (cleaned === text) break;
        text = cleaned;
        continue;
      }
      if (typeof data !== "string") return data;
      text = data.trim();
    }
    throw new Error("Could not read the recipe JSON. Copy the complete JSON using the code block's Copy button, or choose a .json file.");
  }

  function parse(source) {
    const data = readCopiedJSON(source);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Import one recipe at a time as a JSON object.");
    }
    if(data.schema_version!==undefined && ![1,2,3,schemaVersion].includes(data.schema_version)) {
      throw new Error(`Unsupported schema_version. Import a recipe using schema version 1, 2, 3, or ${schemaVersion}.`);
    }
    const usesSeconds = data.schema_version === schemaVersion;

    const title = requiredText(data.title, "title");
    const category = data.category===undefined ? "Uncategorized" : CookbookSettings.categoryName(requiredText(data.category,"category"));
    if(!CookbookSettings.categories().includes(category)) {
      throw new Error(`category must be one of ${CookbookSettings.categories().join(", ")}. Ask the cookbook owner to add a new category in Settings.`);
    }
    const origin = Inventory.originName(requiredText(Object.hasOwn(data,"cuisine") ? data.cuisine : data.origin, "cuisine"));
    if (!origin) throw new Error("cuisine must name a country or region, or be Unspecified.");
    const cook_time = integer(data.cook_time, "cook_time", 1);
    const servings = data.servings === undefined ? undefined : integer(data.servings, "servings", 1);
    const rating = integer(data.rating, "rating", 1, 5);
    const pot_count = integer(data.pot_count, "pot_count", 0);
    if(data.spicy!==undefined && typeof data.spicy!=="boolean") {
      throw new Error("spicy must be a boolean when provided.");
    }
    if(data.advance_prep!==undefined && typeof data.advance_prep!=="boolean") {
      throw new Error("advance_prep must be a boolean when provided.");
    }
    const advance_prep = data.advance_prep === true;
    const advance_prep_note = Forms.normalizeTemperatures(optionalText(data.advance_prep_note,"advance_prep_note"));
    if(advance_prep_note && !advance_prep) {
      throw new Error("Set advance_prep to true when providing an advance_prep_note.");
    }
    if (!Forms.meatTypes.includes(data.meat_type)) {
      throw new Error(`meat_type must be one of ${Forms.meatTypes.join(", ")}.`);
    }
    if (!Array.isArray(data.ingredients) || !data.ingredients.length) {
      throw new Error("ingredients must contain at least one ingredient.");
    }
    if (!Array.isArray(data.steps)) {
      throw new Error("steps must be an array. Use [] if the prep checklist covers the whole recipe.");
    }

    const ids = new Set();
    const ingredients = data.ingredients.map((ingredient, index) => {
      const field = `Ingredient ${index + 1}`;
      const name = requiredText(ingredient?.name, `${field} name`);
      if (typeof ingredient.quantity !== "string") {
        throw new Error(`${field} quantity must be a string.`);
      }
      const prep = Forms.normalizeTemperatures(optionalText(ingredient.prep,`${field} prep`));
      if (ingredient.tags !== undefined && (!Array.isArray(ingredient.tags) || !ingredient.tags.every(tag => typeof tag === "string"))) {
        throw new Error(`${field} tags must be an array of strings when provided.`);
      }
      const id = ingredient.id ?? Forms.ingredientId(name);
      if (typeof id !== "string" || !identifierPattern.test(id) || ids.has(id)) {
        throw new Error(`${field} needs a unique id using lowercase letters, digits, and separating hyphens.`);
      }
      ids.add(id);
      const section = optionalText(ingredient.section,`${field} section`,true);
      const tags = Forms.ingredientTerms(ingredient.tags);
      return {id, name, quantity: ingredient.quantity.trim(), ...(prep ? {prep} : {}), ...(section ? {section} : {}), ...(tags.length ? {tags} : {})};
    });

    const preparedIds = new Set();
    let lastStage = -1, lastSection = "";
    const steps = data.steps.map((step, index) => {
      const field = `Step ${index + 1}`;
      const action = Forms.normalizeTemperatures(requiredText(step?.action, `${field} action`));
      if (!usesSeconds && !heatLevels.includes(step.heat)) {
        throw new Error(`${field} heat must be none, low, medium, or high.`);
      }
      if (!Array.isArray(step.ingredient_ids) || !step.ingredient_ids.every(id => ids.has(id))) {
        throw new Error(`${field} ingredient_ids must be an array of IDs from ingredients.`);
      }
      const timing = usesSeconds
        ? {duration_seconds: integer(step.duration_seconds, `${field} duration_seconds`, 0)}
        : {heat: step.heat, duration: integer(step.duration, `${field} duration`, 0)};
      const section = optionalText(step.section,`${field} section`,true);
      if(section !== lastSection) lastStage = -1;
      lastSection = section;
      const result = {action, ingredient_ids: [...new Set(step.ingredient_ids)], ...timing, ...(section ? {section} : {})};
      if (step.prepared_ids !== undefined) {
        if (!Array.isArray(step.prepared_ids) || !step.prepared_ids.every(id => preparedIds.has(id))) {
          throw new Error(`${field} prepared_ids must be an array of IDs from components made in earlier steps.`);
        }
        if (step.prepared_ids.length) result.prepared_ids = [...new Set(step.prepared_ids)];
      }
      if (step.produces !== undefined) {
        const {id, name} = step.produces ?? {};
        if (typeof id !== "string" || !identifierPattern.test(id) || preparedIds.has(id)) {
          throw new Error(`${field} produces needs a unique id using lowercase letters, digits, and separating hyphens.`);
        }
        result.produces = {id, name: requiredText(name, `${field} produces name`).replace(/\s+/g, " ")};
        preparedIds.add(id);
      }
      if (step.stage !== undefined) {
        const order = stages.indexOf(step.stage);
        if (order === -1) throw new Error(`${field} stage must be prep, cook, or finish.`);
        if (order < lastStage) throw new Error(`${field} is out of order. Use prep, then cook, then finish within each section.`);
        lastStage = order;
        result.stage = step.stage;
      }
      return result;
    });

    if (data.imageEmoji !== undefined && typeof data.imageEmoji !== "string") {
      throw new Error("imageEmoji must be a string.");
    }
    return {
      schema_version: usesSeconds ? schemaVersion : 3, id: Forms.recipeId(title), title, category, origin, cook_time, rating, meat_type: data.meat_type, pot_count,
      ...(servings !== undefined ? {servings} : {}),
      ...(data.spicy !== undefined ? {spicy:data.spicy} : {}),
      advance_prep, ...(advance_prep_note ? {advance_prep_note} : {}),
      ingredients, steps, image_paths: [], imageEmoji: data.imageEmoji?.trim() || ""
    };
  }

  function render() {
    const prompt=getPrompt();
    return `<div class="card import-flow">
        <ol class="import-progress" role="list" aria-label="Import progress">
          <li aria-current="step">Copy prompt</li>
          <li>Paste output</li>
        </ol>
        <section class="import-stage" id="recipe-import-copy">
          <h2>Get the recipe prompt</h2>
          <p>Paste the prompt into your AI tool. Add a recipe website link, paste the recipe text, or attach photos.</p>
          <div class="import-stage-actions">
            <button type="button" class="button button-primary import-main-action" id="copy-recipe-prompt">Copy prompt</button>
            <button type="button" class="button button-ghost" id="import-skip-prompt">I already have JSON</button>
          </div>
          <details class="import-prompt-details" id="recipe-prompt-details">
            <summary><span class="show-prompt-label">Show prompt</span><span class="hide-prompt-label">Hide prompt</span></summary>
            <pre class="import-prompt" id="recipe-prompt" tabindex="0">${Forms.escapeHtml(prompt)}</pre>
          </details>
          <button type="button" class="button button-ghost" id="import-prompt-continue" hidden>I’ve copied the prompt</button>
        </section>
        <section class="import-stage" id="recipe-import-output" hidden>
          <h2>Bring your recipe back</h2>
          <p>Send your AI the prompt and the recipe link, text, or photos. Use the JSON code block's Copy button to copy the complete recipe, then come back here.</p>
          <div class="import-stage-actions">
            <button type="button" class="button button-primary import-main-action" id="paste-recipe-output">Paste output</button>
            <button type="button" class="button button-ghost" id="import-back-to-prompt">Back to prompt</button>
          </div>
          <button type="button" class="button button-ghost" id="import-manual-output">Paste manually or upload a file</button>
          <form class="import-output-form" id="import-recipe-form" hidden>
            <label for="import-recipe-json">Recipe JSON</label>
            <textarea class="input import-json" id="import-recipe-json" spellcheck="false" aria-describedby="import-recipe-status" placeholder="Paste the AI’s JSON here"></textarea>
            <section class="section-builder">
              <h2>Photos <small class="photo-optional">(optional)</small></h2>
              ${RecipePhotos.render("import-image-input")}
            </section>
            <div class="import-actions">
              <input id="import-recipe-file" type="file" accept=".json,application/json" aria-label="Choose a recipe JSON file">
              <button type="submit" class="button button-primary">Import recipe</button>
            </div>
            <p class="import-status recipe-save-status" id="import-recipe-status" role="status" aria-live="polite" aria-atomic="true" hidden></p>
          </form>
        </section>
    </div>`;
  }

  function bind(save, toast, onDraftStateChange) {
    let prompt=getPrompt();
    const copy = document.getElementById("copy-recipe-prompt");
    const paste = document.getElementById("paste-recipe-output");
    const back = document.getElementById("import-back-to-prompt");
    const copyStep = document.getElementById("recipe-import-copy");
    const outputStep = document.getElementById("recipe-import-output");
    const [copyProgress, outputProgress] = document.querySelectorAll(".import-progress li");
    const manualOutput = document.getElementById("import-manual-output");
    const promptDetails = document.getElementById("recipe-prompt-details");
    const promptPreview = document.getElementById("recipe-prompt");
    const continueButton = document.getElementById("import-prompt-continue");
    const form = document.getElementById("import-recipe-form");
    const json = document.getElementById("import-recipe-json");
    const file = document.getElementById("import-recipe-file");
    const status = document.getElementById("import-recipe-status");
    const submit = form.querySelector('button[type="submit"]');
    const feedback = Forms.bindSaveFeedback(submit, status);
    let draft, savedDraft;
    let readingInput = false, saving = false;
    const photos = RecipePhotos.bind(form, null, () => {
      updateSubmit();
      onDraftStateChange();
    });

    function updateSubmit() {
      submit.disabled = saving || readingInput || photos.isBusy();
    }

    function hasPendingInput() {
      return readingInput || file.files.length > 0 || photos.isBusy() || photos.hasPendingURL();
    }

    function matchesDraft(snapshot) {
      if (hasPendingInput() || json.value !== snapshot.source) return false;
      const currentImages = photos.snapshot();
      return currentImages.length === snapshot.images.length && currentImages.every((image, index) => image === snapshot.images[index]);
    }

    function show(message, error = false) {
      status.hidden = !message;
      if (error) status.dataset.state = "error";
      else delete status.dataset.state;
      status.setAttribute("role", error ? "alert" : "status");
      status.setAttribute("aria-live", error ? "assertive" : "polite");
      status.textContent = message;
      status.classList.toggle("error", error);
    }

    function setOutputStep(active) {
      copyStep.hidden = active;
      outputStep.hidden = !active;
      const current = active ? outputProgress : copyProgress;
      const previous = active ? copyProgress : outputProgress;
      current.setAttribute("aria-current", "step");
      previous.removeAttribute("aria-current");
      (active ? paste : copy).focus();
    }

    function openOutputForm() {
      form.hidden = false;
      manualOutput.hidden = true;
      json.focus();
    }

    function setReadingInput(busy) {
      readingInput = busy;
      paste.disabled = busy;
      back.disabled = busy;
      file.disabled = busy;
      json.readOnly = busy;
      updateSubmit();
      onDraftStateChange();
    }

    copy.addEventListener("click", async () => {
      copy.disabled = true;
      prompt=getPrompt();
      promptPreview.textContent=prompt;
      try {
        await navigator.clipboard.writeText(prompt);
        if (!copy.isConnected) return;
        setOutputStep(true);
        toast("Recipe prompt copied");
      } catch {
        if (!copy.isConnected) return;
        promptDetails.open = true;
        continueButton.hidden = false;
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(promptPreview);
        promptPreview.focus();
        selection.removeAllRanges();
        selection.addRange(range);
        toast("Prompt selected. Copy it, then choose I’ve copied the prompt.");
      } finally {
        copy.disabled = false;
      }
    });
    back.addEventListener("click", () => {
      if (!readingInput) setOutputStep(false);
    });
    continueButton.addEventListener("click", () => setOutputStep(true));
    document.getElementById("import-skip-prompt").addEventListener("click", () => {
      setOutputStep(true);
      openOutputForm();
    });
    manualOutput.addEventListener("click", openOutputForm);
    paste.addEventListener("click", async () => {
      if (readingInput) return;
      setReadingInput(true);
      try {
        const output = await navigator.clipboard.readText();
        if (!form.isConnected) return;
        if (output.trim().replace(/\r\n/g, "\n") === prompt) {
          show("Your clipboard still has the prompt. Copy the JSON reply from your AI tool and try again.");
        } else if (output.trim()) {
          json.value = output;
          if (!saving) show("Output pasted. Add a photo if you like, then select Import recipe.");
        } else {
          show("Your clipboard is empty. Copy the JSON from your AI tool, then paste it here.");
        }
      } catch {
        if (form.isConnected) show("Paste the copied JSON into the box using your keyboard or device’s Paste menu.");
      } finally {
        setReadingInput(false);
        if (form.isConnected && !outputStep.hidden) openOutputForm();
      }
    });

    json.addEventListener("input", () => {
      if (!saving) show("");
      onDraftStateChange();
    });
    file.addEventListener("change", async () => {
      const selected = file.files[0];
      if (!selected || readingInput) return;
      setReadingInput(true);
      try {
        const content = await selected.text();
        if (form.isConnected) {
          json.value = content;
          if (!saving) show("");
        }
      } catch {
        if (form.isConnected) show("Could not read that file. Try pasting its contents.", true);
      } finally {
        file.value = "";
        setReadingInput(false);
      }
    });

    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (saving || readingInput || photos.isBusy()) return;
      show("");
      try {
        if (draft?.source !== json.value) draft = {source: json.value, recipe: parse(json.value)};
      } catch (error) {
        show(error.message, true);
        json.focus();
        return;
      }
      const { source, recipe } = draft;
      saving = true;
      updateSubmit();
      feedback.start();
      try {
        if (photos.hasPendingURL() && !await photos.addPendingURL()) return;
        if (!form.isConnected) return;
        const images = photos.snapshot();
        const snapshot = { source, images };
        const editingId = savedDraft?.id;
        const id = editingId ?? recipe.id;
        const result = await save(
          {...recipe, id, image_paths: [...images]},
          () => form.isConnected && !outputStep.hidden && !form.hidden && matchesDraft(snapshot),
          editingId
        );
        if (result === true || result?.id) {
          savedDraft = {...snapshot, id: result?.id ?? id};
          if (form.isConnected && !matchesDraft(snapshot)) show("Saved. Your newer changes are still unsaved.");
          onDraftStateChange();
        }
      } catch (error) {
        if (form.isConnected) feedback.fail(error);
      } finally {
        saving = false;
        updateSubmit();
        feedback.finish();
      }
    });
    return () => savedDraft ? !matchesDraft(savedDraft) : Boolean(json.value.trim() || hasPendingInput() || photos.snapshot().length);
  }

  return {render, bind, parse, getPrompt};
})();
