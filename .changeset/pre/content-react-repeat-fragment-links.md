---
"@topik/content-react": patch
---

Following a link to the fragment that the URL already has now reveals its target again. A reader who followed a link into a tab, switched to another tab and clicked the link again stayed where they were, because browsers fire no `hashchange` for an unchanged fragment. Tabs, code groups and accordions now also react to such a click, from any link on the page, unless the application handled the click itself.
