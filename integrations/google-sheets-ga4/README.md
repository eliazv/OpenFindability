# Optional GA4 → Google Sheets, owner OAuth

This standalone Apps Script is a free-of-intermediary fallback for ChatGPT plans without custom MCP. It runs only if the owner deploys it, grants scopes and installs its trigger.

1. Create a **private** Google Sheet or reuse the existing private OpenFindability workbook. Do not publish or share it publicly.
2. Create a separate standalone Apps Script project (script.google.com), copy Code.gs and the manifest appsscript.json. Set script property SPREADSHEET_ID to the private workbook ID.
3. Enable Google Analytics Admin API, Analytics Data API and Google Sheets API in the script's linked Google Cloud project.
4. Run setupGa4Sync with the Google owner account. It discovers properties (initially disabled) and installs only its own daily trigger near 07:00 Europe/Rome. Set enabled=TRUE in GA4_Properties for the properties you want exported, then run syncGa4Daily manually.
5. Connect Google Drive in ChatGPT and ask it to read the private sheet. Run refreshGa4Properties when Google access changes; existing enabled choices are preserved for still-visible properties.

GA4_Daily retains a rolling 90-day daily window; GA4_Overview uses a true 28-day aggregate for unique users. GA4_Events, GA4_Acquisition and GA4_Landing use 28-day top rows, with GA4_Coverage indicating returned vs available rows, timezone, quality and timestamps. Do not add distinct users across days or dimensions. D-3 cutoff is conservative; property timezone comes from report metadata. API failures preserve the previous property data and show GA4_Status=failed. Disabled or revoked properties stop being refreshed; historical export remains until the owner deletes those rows. This script never writes GSC or OF_* tabs. Values are written via Sheets API RAW so external strings cannot execute as formulas.

Large portfolios rotate through at most eight properties per trigger, subject to Apps Script execution time and Google quotas; for fresher data run manually additional times. Not a real-time MCP, not exhaustive raw GA4 events. No new subscription required; Google API/Apps Script/Sheet limits still apply. No script is deployed by committing these files.

Security: do not publish as web app, do not place secrets in source, do not grant spreadsheet access to others unless intended, revoke Apps Script OAuth grant and delete trigger when no longer used.
