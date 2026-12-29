(() => {
    "use strict";

    const IMPORT_TAG = "ubx-import";
    const BODY_TAG = "ubx-body";
    const ARG_TAG = "ubx-arg";

    // Elements that can execute code, embed active content,
    // or affect the importing document.
    const BLOCKED_TAGS = new Set([
        "script",
        "style",
        "iframe",
        "frame",
        "frameset",
        "object",
        "embed",
        "applet",
        "portal",
        "link",
        "meta",
        "base",
        "template",
        "noscript",
        "svg",
        "math"
    ]);

    // Attributes that can execute code or inject HTML.
    const BLOCKED_ATTRS = new Set([
        "srcdoc",
        "formaction",
        "action",
        "xmlns"
    ]);

    // Only allow URLs that cannot execute scripts.
    function safeURL(value) {
        value = value.trim();

        if (/^(javascript|vbscript):/i.test(value))
            return false;

        if (/^data:/i.test(value) && !/^data:image\//i.test(value))
            return false;

        return true;
    }

    // Reject dangerous inline CSS.
    function safeStyle(value) {
        if (/@import/i.test(value))
            return false;

        if (/expression\s*\(/i.test(value))
            return false;

        if (/url\s*\(\s*['"]?\s*(javascript|vbscript|data):/i.test(value))
            return false;

        if (/behavior\s*:/i.test(value))
            return false;

        if (/-moz-binding/i.test(value))
            return false;

        return true;
    }

    // Remove unsafe elements and attributes recursively.
    function sanitize(root) {
        for (const element of [...root.querySelectorAll("*")]) {
            if (BLOCKED_TAGS.has(element.localName)) {
                element.remove();
                continue;
            }

            for (const attr of [...element.attributes]) {
                const name = attr.name.toLowerCase();
                const value = attr.value;

                // Inline event handlers.
                if (name.startsWith("on")) {
                    element.removeAttribute(attr.name);
                    continue;
                }

                if (BLOCKED_ATTRS.has(name)) {
                    element.removeAttribute(attr.name);
                    continue;
                }

                // Dangerous URL attributes.
                if (
                    ["href", "src", "xlink:href", "action",
                     "formaction", "poster", "cite"].includes(name)
                ) {
                    if (!safeURL(value))
                        element.removeAttribute(attr.name);

                    continue;
                }

                // Inline CSS.
                if (name === "style" && !safeStyle(value)) {
                    element.removeAttribute(attr.name);
                }
            }
        }

        // Also sanitize attributes on the root itself.
        if (root.nodeType === Node.ELEMENT_NODE) {
            for (const attr of [...root.attributes]) {
                const name = attr.name.toLowerCase();

                if (
                    name.startsWith("on") ||
                    BLOCKED_ATTRS.has(name) ||
                    (
                        ["href", "src", "xlink:href", "poster"].includes(name) &&
                        !safeURL(attr.value)
                    ) ||
                    (
                        name === "style" &&
                        !safeStyle(attr.value)
                    )
                ) {
                    root.removeAttribute(attr.name);
                }
            }
        }

        return root;
    }

    // Parse args="A: value; B: value".
    function parseArgs(input) {
        const args = new Map();

        for (const part of input.split(";")) {
            const index = part.indexOf(":");

            if (index === -1)
                continue;

            const name = part.slice(0, index).trim();
            const value = part.slice(index + 1).trim();

            if (name)
                args.set(name, value);
        }

        return args;
    }

    // Replace ubx-arg elements with their supplied values.
    function replaceArgs(root, args) {
        for (const element of root.querySelectorAll(ARG_TAG)) {
            const name = element.getAttribute("name");

            if (name && args.has(name)) {
                element.textContent = args.get(name);
            }
        }

        // Make arguments available to CSS var(--NAME).
        for (const [name, value] of args) {
            if (/^[a-zA-Z_][\w-]*$/.test(name)) {
                root.style.setProperty(`--${name}`, value);
            }
        }
    }

    // Force the basic layout, regardless of author's inline CSS.
    function applyLayout(root) {
        root.style.setProperty("display", "inline-flex", "important");
        root.style.setProperty("flex-direction", "row", "important");
    }

    // Generate a predictable ID from the import URL.
    function makeID(url) {
        return "ubx-" + url
            .replace(/^https?:\/\//, "")
            .replace(/[^a-zA-Z0-9_-]/g, "-")
            .replace(/-+/g, "-")
            .replace(/-$/, "");
    }

    async function importUserbox(element) {
        const src = element.getAttribute("src");

        if (!src)
            return;

        try {
            const url = new URL(src, document.baseURI);

            // The fragment selects an element within the remote document.
            const selector = url.hash
                ? decodeURIComponent(url.hash.slice(1))
                : null;

            url.hash = "";

            const response = await fetch(url.href, {
                mode: "cors",
                credentials: "omit"
            });

            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);

            const html = await response.text();

            const remote = new DOMParser().parseFromString(
                html,
                "text/html"
            );

            let source;

            if (selector) {
                // ID selection, not arbitrary CSS selectors.
                source = remote.getElementById(selector);
            } else {
                source = remote.querySelector(BODY_TAG);
            }

            if (!source) {
                throw new Error(
                    selector
                        ? `Element #${selector} not found`
                        : "No ubx-body found"
                );
            }

            // Only import a ubx-body, even if the selected
            // element is a container with other content.
            let body;

            if (source.localName === BODY_TAG) {
                body = source.cloneNode(true);
            } else {
                body = source.querySelector(BODY_TAG);

                if (!body)
                    throw new Error("Selected element has no ubx-body");

                body = body.cloneNode(true);
            }

            // Sanitize before inserting into the live document.
            sanitize(body);

            const args = parseArgs(
                element.getAttribute("args") || ""
            );

            replaceArgs(body, args);
            applyLayout(body);

            const wrapper = document.createElement("div");

            wrapper.className = "ubx";
            wrapper.id = makeID(src);

            wrapper.appendChild(body);

            element.replaceWith(wrapper);

        } catch (error) {
            console.warn("[ubx] Import failed:", src, error);

            const fallback = document.createElement("div");
            fallback.className = "ubx ubx-error";
            fallback.textContent = "Failed to load userbox.";

            element.replaceWith(fallback);
        }
    }

    async function init() {
        const imports = [...document.querySelectorAll(IMPORT_TAG)];

        // Import sequentially, so the page doesn't overwhelm
        // remote hosts with many simultaneous requests.
        for (const element of imports) {
            await importUserbox(element);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
(() => {
    "use strict";

    const IMPORT_TAG = "ubx-import";
    const BODY_TAG = "ubx-body";
    const ARG_TAG = "ubx-arg";

    // Elements that can execute code, embed active content,
    // or affect the importing document.
    const BLOCKED_TAGS = new Set([
        "script",
        "style",
        "iframe",
        "frame",
        "frameset",
        "object",
        "embed",
        "applet",
        "portal",
        "link",
        "meta",
        "base",
        "template",
        "noscript",
        "svg",
        "math"
    ]);

    // Attributes that can execute code or inject HTML.
    const BLOCKED_ATTRS = new Set([
        "srcdoc",
        "formaction",
        "action",
        "xmlns"
    ]);

    // Only allow URLs that cannot execute scripts.
    function safeURL(value) {
        value = value.trim();

        if (/^(javascript|vbscript|data):/i.test(value))
            return false;

        return true;
    }

    // Reject dangerous inline CSS.
    function safeStyle(value) {
        if (/@import/i.test(value))
            return false;

        if (/expression\s*\(/i.test(value))
            return false;

        if (/url\s*\(\s*['"]?\s*(javascript|vbscript|data):/i.test(value))
            return false;

        if (/behavior\s*:/i.test(value))
            return false;

        if (/-moz-binding/i.test(value))
            return false;

        return true;
    }

    // Remove unsafe elements and attributes recursively.
    function sanitize(root) {
        for (const element of [...root.querySelectorAll("*")]) {
            if (BLOCKED_TAGS.has(element.localName)) {
                element.remove();
                continue;
            }

            for (const attr of [...element.attributes]) {
                const name = attr.name.toLowerCase();
                const value = attr.value;

                // Inline event handlers.
                if (name.startsWith("on")) {
                    element.removeAttribute(attr.name);
                    continue;
                }

                if (BLOCKED_ATTRS.has(name)) {
                    element.removeAttribute(attr.name);
                    continue;
                }

                // Dangerous URL attributes.
                if (
                    ["href", "src", "xlink:href", "action",
                     "formaction", "poster", "cite"].includes(name)
                ) {
                    if (!safeURL(value))
                        element.removeAttribute(attr.name);

                    continue;
                }

                // Inline CSS.
                if (name === "style" && !safeStyle(value)) {
                    element.removeAttribute(attr.name);
                }
            }
        }

        // Also sanitize attributes on the root itself.
        if (root.nodeType === Node.ELEMENT_NODE) {
            for (const attr of [...root.attributes]) {
                const name = attr.name.toLowerCase();

                if (
                    name.startsWith("on") ||
                    BLOCKED_ATTRS.has(name) ||
                    (
                        ["href", "src", "xlink:href", "poster"].includes(name) &&
                        !safeURL(attr.value)
                    ) ||
                    (
                        name === "style" &&
                        !safeStyle(attr.value)
                    )
                ) {
                    root.removeAttribute(attr.name);
                }
            }
        }

        return root;
    }

    // Parse args="A: value; B: value".
    function parseArgs(input) {
        const args = new Map();

        for (const part of input.split(";")) {
            const index = part.indexOf(":");

            if (index === -1)
                continue;

            const name = part.slice(0, index).trim();
            const value = part.slice(index + 1).trim();

            if (name)
                args.set(name, value);
        }

        return args;
    }

    // Replace ubx-arg elements with their supplied values.
    function replaceArgs(root, args) {
        for (const element of root.querySelectorAll(ARG_TAG)) {
            const name = element.getAttribute("name");

            if (name && args.has(name)) {
                element.textContent = args.get(name);
            }
        }

        // Make arguments available to CSS var(--NAME).
        for (const [name, value] of args) {
            if (/^[a-zA-Z_][\w-]*$/.test(name)) {
                root.style.setProperty(`--${name}`, value);
            }
        }
    }

    // Force the basic layout, regardless of author's inline CSS.
    function applyLayout(root) {
        root.style.setProperty("display", "inline-flex", "important");
        root.style.setProperty("flex-direction", "row", "important");
    }

    // Generate a predictable ID from the import URL.
    function makeID(url) {
        return "ubx-" + url
            .replace(/^https?:\/\//, "")
            .replace(/[^a-zA-Z0-9_-]/g, "-")
            .replace(/-+/g, "-")
            .replace(/-$/, "");
    }

    async function importUserbox(element) {
        const src = element.getAttribute("src");

        if (!src)
            return;

        try {
            const url = new URL(src, document.baseURI);

            // The fragment selects an element within the remote document.
            const selector = url.hash
                ? decodeURIComponent(url.hash.slice(1))
                : null;

            url.hash = "";

            const response = await fetch(url.href, {
                mode: "cors",
                credentials: "omit"
            });

            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);

            const html = await response.text();

            const remote = new DOMParser().parseFromString(
                html,
                "text/html"
            );

            let source;

            if (selector) {
                // ID selection, not arbitrary CSS selectors.
                source = remote.getElementById(selector);
            } else {
                source = remote.querySelector(BODY_TAG);
            }

            if (!source) {
                throw new Error(
                    selector
                        ? `Element #${selector} not found`
                        : "No ubx-body found"
                );
            }

            // Only import a ubx-body, even if the selected
            // element is a container with other content.
            let body;

            if (source.localName === BODY_TAG) {
                body = source.cloneNode(true);
            } else {
                body = source.querySelector(BODY_TAG);

                if (!body)
                    throw new Error("Selected element has no ubx-body");

                body = body.cloneNode(true);
            }

            // Sanitize before inserting into the live document.
            sanitize(body);

            const args = parseArgs(
                element.getAttribute("args") || ""
            );

            replaceArgs(body, args);
            applyLayout(body);

            const wrapper = document.createElement("div");

            wrapper.className = "ubx";
            wrapper.id = makeID(src);

            wrapper.appendChild(body);

            element.replaceWith(wrapper);

        } catch (error) {
            console.warn("[ubx] Import failed:", src, error);

            const fallback = document.createElement("div");
            fallback.className = "ubx ubx-error";
            fallback.textContent = "Failed to load userbox.";

            element.replaceWith(fallback);
        }
    }

    async function init() {
        const imports = [...document.querySelectorAll(IMPORT_TAG)];

        // Import sequentially, so the page doesn't overwhelm
        // remote hosts with many simultaneous requests.
        for (const element of imports) {
            await importUserbox(element);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
