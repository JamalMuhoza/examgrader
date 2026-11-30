# Exam Tool - Google Drive / Sheets server

This optional Apps Script receives graded PDFs and gradebook rows from Exam Tool and stores them in your own Google Drive.

What it creates:
- Folder `Exam Tool/<exam title> (<version>)` with one PDF per student (re-saving replaces the earlier file of the same name).
- Spreadsheet `Exam Tool - Gradebook` (inside the `Exam Tool` folder) with one tab per exam. Rows are updated by Student ID. The first tab, `All exams`, is rebuilt from the exam tabs on every save: one row per student (matched by Student ID), the average, and a percent and points column per exam, with a green-yellow-red colour scale on the percent columns.
- Folder `Exam Tool/Exams` with one JSON file per exam (`<title> (<version>).json`, replaced on each save): the exam, the per-student grading records (scores, marks, comments, flags, approval) and scan records without images. Data URLs and blobs are removed and a file is limited to about 20 MB. The app saves to it automatically and lists it on the Exams screen ("In Drive") so an exam can be opened on another device. Actions: `saveExam`, `listExams`, `loadExam` (same sign-in as every other action).

## Deploy

1. Go to https://script.google.com and click **New project** (or, from a Google Sheet, **Extensions > Apps Script**). Name it "Exam Tool server".
2. Replace the contents of `Code.gs` with the file `server/Code.gs` from this folder. Save.
3. **Project Settings** (gear icon) > **Script properties** > **Add script property**:
   - `TOKEN`: a long random secret. Only needed until step 11 switches the server to sign-in.
   - `GEMINI_KEY`: only if you want written answers graded automatically by AI. Create a free key at https://aistudio.google.com (Get API key) and paste it here. Never put this key in the web app.
   Click **Save script properties**.
4. Click **Deploy > New deployment**. Click the gear next to "Select type" and choose **Web app**.
5. Description: "Exam Tool". **Execute as: Me**. **Who has access: Anyone**. Click **Deploy**.
6. Click **Authorize access** and allow access for your account (Drive, Sheets, and "Connect to an external service", which the AI grading uses to reach Google's Gemini API).
7. Copy the **Web app URL** (ends in `/exec`).
8. Open Exam Tool. On the sign-in screen enter your class email and password and paste the Web app URL (asked once). The server answers that it is not switched to sign-in yet; click **Continue with the shared token**, open **Settings > Google Drive / Sheets**, paste the same token and click **Test connection**.
9. On the **Results** screen use **Save to Google Drive**.
10. Optional AI grading: **Settings > AI grading of written answers (Google Gemini)** > tick the box > **Test connection and load models**. Leave the model on Automatic unless you want a specific one.

After editing `Code.gs` later, use **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy** so the same URL serves the new code. If a new version needs a new permission (for example the AI grading after upgrading), run any function once from the editor or re-open the deployment to approve it.

## Switch the server to sign-in (one user, no token)

11. After step 8, the sign-in you tried is remembered by the server (script property `PENDING_OWNER`, the admin email the class server returned). In the Apps Script editor choose the function **setOwner** in the toolbar and click **Run**. It writes `OWNER_EMAILS` (that one email, nobody types it) and from then on every request needs your class email and password; the shared token stops working. Sign in again in Exam Tool.
12. The server checks each sign-in with the class server (`CLASS_LOGIN_URL`, set in the code to the Introduction to Organic and Biochemistry class server; override with a script property of the same name), accepts only an admin whose email is in `OWNER_EMAILS`, and remembers a good sign-in for 6 hours. Passwords are never sent or stored: the app sends only `h` = SHA-256 of "email:password", the same value the class pages use.
13. To go back to the shared token (recovery), run **clearOwner** in the editor.

## Answer keys: AI proposal (aiKey)

- The server action `aiKey` takes `{ model, prompt, maxPoints, typedKey, images: [up to 6 student answer-box crops] }` and returns `{ answer, rubric: [{ item, points }], confidence, note }`; the rubric points are made to add up to the maximum. It is used by **Auto key** in the Scan and Setup screens and counts against the same daily AI limit. The teacher always confirms or edits the proposal before anything is graded.
- Drive names: the folder and gradebook called "Exam Grader" are renamed to "Exam Tool" and "Exam Tool - Gradebook" the first time a PDF or gradebook is saved; nothing is copied or lost.

## AI grading (optional)

- The server action `aiModels` lists the Gemini models your key may use; `aiGrade` sends one student answer-box image (plus, when a key was uploaded, the same box from the teacher's key copy as `keyImageB64`, labelled ANSWER KEY AND RUBRIC; optional teacher-graded example images; the question, typed answer key, rubric and preset comments) to `models/<model>:generateContent` and returns points, a rubric breakdown, a short comment, a legibility flag, a confidence level and suggested pen marks.
- The app applies each result as a draft grade with red-pen marks; the teacher can correct anything and nothing is final until the teacher approves. Low-confidence and illegible answers are flagged for attention.
- Free tier: Google limits requests per minute and per day for each model. The app paces itself (12 per minute by default) and stops at a daily limit you set (480 by default). If Google answers "rate limited", the app pauses and resumes.
- Privacy: on Google's free tier, submitted content may be used by Google to improve its products and may be read by human reviewers. Only the answer-box crop is sent (no name, no ID, no cover page). Check your school's privacy rules before using it.

## AI reading of exam documents (optional)

- On **Exam template > Upload my exam**, the app first reads the document itself (Word .docx, PDF text, .txt). When that finds no questions, looks incomplete, or the file has scanned pages or photos, and AI is turned on in Settings, it calls the server action `aiExtract` (it can also be started with **Use AI to read my exam**).
- `aiExtract` takes `{ model, text, images (JPEG base64, at most 8 per request), part, parts }` and calls `models/<model>:generateContent` with a JSON response schema. It returns `{ title, mc: [{ number, stem, choices, correct (0-based index or null), points }], sa: [{ number, prompt, points, key, rubric, lines }] }`.
- The model is told to copy questions word for word, keep chemistry notation, never answer or add questions, and leave `correct` empty when the document does not mark the answer. The app sends long documents in parts of about 25,000 characters and joins the results in order, applies an answer-key list found anywhere in the document, flags question text that does not match the document, and shows everything for the teacher to check before the exam is created.
- One document part or one group of up to 8 page images is one request, counted against the same daily limit as AI grading. Only the exam document is sent (no student data).
- After updating `Code.gs`, deploy a new version (see above) so the `aiExtract` action is available.

## Notes

- "Anyone" access is needed so the browser app can reach the script without a Google sign-in; requests without the correct token are refused.
- Requests are sent as `text/plain` JSON, which avoids a CORS preflight that Apps Script does not answer.
- Each PDF is sent as one request. Apps Script limits a request to about 50 MB, far above a normal exam packet.
