/* ==========================================================================
   Course Feedback System — Frontend Logic (Vanilla JavaScript)
   - Zero credentials or Google Sheets configuration exposed in frontend.
   - Connects securely to Google Apps Script via google.script.run (primary)
     or a deployed Apps Script Web App URL (optional external hosting).
   - Never simulates or fakes successful submissions.
   ========================================================================== */

(function () {
  "use strict";

  var REQUIRED_FIELDS = [
    "courseName",
    "courseDuration",
    "positiveFeedback",
    "negativeFeedback",
    "suggestedImprovements",
    "satisfactionRating"
  ];

  var ERROR_MESSAGES = {
    courseName: "من فضلك اختار اسم الكورس.",
    courseDuration: "من فضلك اختار بقالك قد إيه بتحضر الكورس.",
    positiveFeedback: "من فضلك اكتب أكتر حاجة عجبتك في الكورس لحد دلوقتي.",
    negativeFeedback: "من فضلك شاركنا الحاجات اللي حاسس إنها محتاجة تتحسن.",
    suggestedImprovements: "من فضلك اكتب اقتراحك لتطوير الكورس والاستفادة منه أكتر.",
    satisfactionRating: "من فضلك اختار تقييمك العام من 1 إلى 5."
  };

  var MAX_TEXT_LENGTH = 3000;

  // DOM References
  var form = document.getElementById("feedbackForm");
  var formCard = document.getElementById("formCard");
  var successCard = document.getElementById("successCard");
  var courseSelect = document.getElementById("courseName");

  var progressLabel = document.getElementById("progressLabel");
  var progressPercent = document.getElementById("progressPercent");
  var progressFill = document.getElementById("progressFill");
  var progressBarTrack = document.getElementById("progressBarTrack");

  var submitBtn = document.getElementById("submitBtn");
  var submitSpinner = document.getElementById("submitSpinner");
  var submitBtnText = document.getElementById("submitBtnText");
  var submitBtnIcon = document.getElementById("submitBtnIcon");

  var submitErrorBanner = document.getElementById("submitErrorBanner");
  var submitErrorTitle = document.getElementById("submitErrorTitle");
  var submitErrorMessage = document.getElementById("submitErrorMessage");

  var receiptPill = document.getElementById("receiptPill");
  var receiptId = document.getElementById("receiptId");
  var newResponseBtn = document.getElementById("newResponseBtn");

  // Runtime state
  var isSubmitting = false;
  var currentRequestId = generateRequestId();

  /**
   * Generates a non-personal idempotency token for duplicate submission protection.
   */
  function generateRequestId() {
    var randomPart = "";
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var bytes = new Uint8Array(8);
      window.crypto.getRandomValues(bytes);
      for (var i = 0; i < bytes.length; i++) {
        randomPart += bytes[i].toString(16).padStart(2, "0");
      }
    } else {
      randomPart = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return "req-" + Date.now().toString(36) + "-" + randomPart.slice(0, 12);
  }

  /**
   * Checks whether the page is running inside Google Apps Script HtmlService.
   */
  function isAppsScriptRuntime() {
    return (
      typeof window.google !== "undefined" &&
      window.google &&
      window.google.script &&
      window.google.script.run
    );
  }

  /**
   * Returns an optional external Web App URL if configured via global/meta.
   * Note: Public Web App URL only — no credentials or spreadsheet IDs.
   */
  function getExternalWebAppUrl() {
    if (typeof window.FEEDBACK_WEB_APP_URL === "string" && window.FEEDBACK_WEB_APP_URL.trim()) {
      return window.FEEDBACK_WEB_APP_URL.trim();
    }
    var meta = document.querySelector('meta[name="feedback-web-app-url"]');
    if (meta && meta.content && meta.content.trim()) {
      return meta.content.trim();
    }
    return "";
  }

  /**
   * Safely gets the current value of a form field.
   */
  function getFieldValue(fieldName) {
    if (fieldName === "courseDuration" || fieldName === "satisfactionRating") {
      var checked = form.querySelector('input[name="' + fieldName + '"]:checked');
      return checked ? checked.value.trim() : "";
    }
    var el = document.getElementById(fieldName);
    return el ? el.value : "";
  }

  /**
   * Checks whether a single required field has a valid non-empty value.
   */
  function isFieldFilled(fieldName) {
    var raw = getFieldValue(fieldName);
    if (fieldName === "satisfactionRating") {
      var num = Number(raw);
      return Number.isInteger(num) && num >= 1 && num <= 5;
    }
    return raw.trim().length > 0;
  }

  /**
   * Updates the top progress bar based on completed required fields.
   */
  function updateProgress() {
    var completed = 0;
    for (var i = 0; i < REQUIRED_FIELDS.length; i++) {
      if (isFieldFilled(REQUIRED_FIELDS[i])) {
        completed++;
      }
    }

    var total = REQUIRED_FIELDS.length;
    var percent = Math.round((completed / total) * 100);

    progressFill.style.width = percent + "%";
    progressPercent.textContent = percent + "%";
    progressBarTrack.setAttribute("aria-valuenow", String(percent));

    if (completed === total) {
      progressLabel.textContent = "ممتاز! كل الأسئلة الأساسية مكتملة وجاهز للإرسال";
    } else {
      progressLabel.textContent = "اكتمل " + completed + " من " + total + " أسئلة أساسية";
    }
  }

  /**
   * Updates character counters for textareas.
   */
  function updateCharCounter(textarea) {
    var counter = form.querySelector('.char-count[data-for="' + textarea.id + '"]');
    if (!counter) return;
    var len = textarea.value.length;
    counter.textContent = len + " / " + MAX_TEXT_LENGTH;
  }

  /**
   * Displays or clears an inline validation error for a field.
   */
  function setFieldError(fieldName, message) {
    var group = form.querySelector('.field-group[data-field="' + fieldName + '"]');
    var errorEl = document.getElementById(fieldName + "Error");
    if (!group || !errorEl) return;

    if (message) {
      group.classList.add("has-error");
      errorEl.textContent = message;
    } else {
      group.classList.remove("has-error");
      errorEl.textContent = "";
    }
  }

  /**
   * Shows or hides the global submission error banner without altering inputs.
   */
  function showSubmitError(title, message) {
    submitErrorTitle.textContent = title || "حصلت مشكلة أثناء إرسال تقييمك";
    submitErrorMessage.textContent =
      message || "إجاباتك لسه محفوظة زي ما هي — تقدر تحاول تبعتها تاني دلوقتي.";
    submitErrorBanner.hidden = false;
    submitErrorBanner.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function hideSubmitError() {
    submitErrorBanner.hidden = true;
  }

  /**
   * Toggles loading state on the Submit button and prevents duplicate clicks.
   */
  function setLoadingState(loading) {
    isSubmitting = loading;
    submitBtn.disabled = loading;
    submitSpinner.hidden = !loading;
    submitBtnIcon.hidden = loading;
    submitBtnText.textContent = loading ? "جاري إرسال تقييمك..." : "إرسال التقييم";
  }

  /**
   * Validates all required fields and text lengths.
   * Returns { valid: boolean, firstInvalidField: string | null }.
   */
  function validateForm() {
    var firstInvalid = null;

    for (var i = 0; i < REQUIRED_FIELDS.length; i++) {
      var field = REQUIRED_FIELDS[i];
      if (!isFieldFilled(field)) {
        setFieldError(field, ERROR_MESSAGES[field]);
        if (!firstInvalid) firstInvalid = field;
      } else {
        var val = getFieldValue(field);
        if (val.length > MAX_TEXT_LENGTH) {
          setFieldError(field, "النص أطول من الحد المسموح (" + MAX_TEXT_LENGTH + " حرف).");
          if (!firstInvalid) firstInvalid = field;
        } else {
          setFieldError(field, "");
        }
      }
    }

    // Optional field length validation
    var additional = getFieldValue("additionalComments");
    if (additional.length > MAX_TEXT_LENGTH) {
      setFieldError(
        "additionalComments",
        "النص أطول من الحد المسموح (" + MAX_TEXT_LENGTH + " حرف)."
      );
      if (!firstInvalid) firstInvalid = "additionalComments";
    } else {
      setFieldError("additionalComments", "");
    }

    return {
      valid: !firstInvalid,
      firstInvalidField: firstInvalid
    };
  }

  /**
   * Scrolls smoothly to and focuses the first invalid field.
   */
  function focusField(fieldName) {
    var group = form.querySelector('.field-group[data-field="' + fieldName + '"]');
    if (group) {
      group.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    var target =
      document.getElementById(fieldName) ||
      form.querySelector('input[name="' + fieldName + '"]');
    if (target && typeof target.focus === "function") {
      setTimeout(function () {
        target.focus({ preventScroll: true });
      }, 260);
    }
  }

  /**
   * Collects clean payload while preserving Arabic text and multiline line breaks.
   * Contains ZERO personally identifying information.
   */
  function buildPayload() {
    return {
      requestId: currentRequestId,
      courseName: getFieldValue("courseName").trim(),
      courseDuration: getFieldValue("courseDuration").trim(),
      positiveFeedback: getFieldValue("positiveFeedback").trim(),
      negativeFeedback: getFieldValue("negativeFeedback").trim(),
      suggestedImprovements: getFieldValue("suggestedImprovements").trim(),
      satisfactionRating: Number(getFieldValue("satisfactionRating")),
      additionalComments: getFieldValue("additionalComments").trim()
    };
  }

  /**
   * Sends payload to Google Apps Script backend.
   * Returns a Promise resolving with { success: boolean, submissionId?: string, error?: string }.
   */
  function sendToBackend(payload) {
    if (isAppsScriptRuntime()) {
      return new Promise(function (resolve, reject) {
        window.google.script.run
          .withSuccessHandler(function (response) {
            resolve(response);
          })
          .withFailureHandler(function (err) {
            reject(err);
          })
          .submitFeedback(payload);
      });
    }

    var webAppUrl = getExternalWebAppUrl();
    if (webAppUrl) {
      return fetch(webAppUrl, {
        method: "POST",
        redirect: "follow",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify(payload)
      }).then(function (res) {
        if (!res.ok) {
          throw new Error("HTTP_" + res.status);
        }
        return res.json();
      });
    }

    return Promise.reject(new Error("BACKEND_NOT_CONNECTED"));
  }

  /**
   * Displays the confirmed success screen.
   */
  function showSuccessScreen(submissionId) {
    hideSubmitError();
    formCard.hidden = true;
    successCard.hidden = false;

    if (submissionId) {
      receiptId.textContent = submissionId;
      receiptPill.hidden = false;
    } else {
      receiptPill.hidden = true;
    }

    progressFill.style.width = "100%";
    progressPercent.textContent = "100%";
    progressBarTrack.setAttribute("aria-valuenow", "100");
    progressLabel.textContent = "تم إرسال تقييمك بنجاح";

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /**
   * Resets form for submitting feedback on another course.
   */
  function resetForNewResponse() {
    form.reset();
    currentRequestId = generateRequestId();
    hideSubmitError();

    for (var i = 0; i < REQUIRED_FIELDS.length; i++) {
      setFieldError(REQUIRED_FIELDS[i], "");
    }
    setFieldError("additionalComments", "");

    var textareas = form.querySelectorAll("textarea");
    for (var j = 0; j < textareas.length; j++) {
      updateCharCounter(textareas[j]);
    }

    successCard.hidden = true;
    formCard.hidden = false;
    updateProgress();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /**
   * Optional dynamic hydration of the course list from Code.gs.
   */
  function loadCoursesFromBackend() {
    if (!isAppsScriptRuntime()) return;
    try {
      window.google.script.run
        .withSuccessHandler(function (courses) {
          if (!Array.isArray(courses) || courses.length === 0) return;
          var previousValue = courseSelect.value;
          courseSelect.innerHTML = "";

          var placeholderOption = document.createElement("option");
          placeholderOption.value = "";
          placeholderOption.disabled = true;
          placeholderOption.selected = !previousValue;
          placeholderOption.textContent = "اختر الكورس...";
          courseSelect.appendChild(placeholderOption);

          for (var i = 0; i < courses.length; i++) {
            var name = String(courses[i] || "").trim();
            if (!name) continue;
            var opt = document.createElement("option");
            opt.value = name;
            opt.textContent = name;
            if (name === previousValue) {
              opt.selected = true;
            }
            courseSelect.appendChild(opt);
          }
        })
        .withFailureHandler(function () {
          // Keep default HTML dropdown options silently if optional fetch fails
        })
        .getCourses();
    } catch (_ignored) {
      // Fallback to default HTML options
    }
  }

  /**
   * Maps backend or network errors to clear, helpful Egyptian Arabic messages.
   */
  function formatErrorForUser(error) {
    var msg = error && error.message ? String(error.message) : String(error || "");

    if (msg === "BACKEND_NOT_CONNECTED") {
      return {
        title: "النموذج غير متصل حاليًا بـ Google Apps Script",
        message:
          "افتح الاستبيان من خلال رابط Google Apps Script المنشور عشان نقدر نحفظ إجاباتك في Google Sheets. إجاباتك لسه محفوظة قدامك."
      };
    }

    if (msg.indexOf("Failed to fetch") !== -1 || msg.indexOf("NetworkError") !== -1) {
      return {
        title: "مفيش اتصال بالإنترنت حاليًا",
        message:
          "اتأكد من اتصال الإنترنت وحاول تضغط إرسال تاني. إجاباتك لسه محفوظة ومش هتضيع."
      };
    }

    return {
      title: "حصلت مشكلة مؤقتة أثناء حفظ تقييمك",
      message:
        "متقلقش، إجاباتك لسه موجودة زي ما هي. استنى ثواني وحاول تضغط «إرسال التقييم» تاني."
    };
  }

  // Handle Form Submission
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (isSubmitting) return;

    hideSubmitError();
    var validation = validateForm();
    if (!validation.valid) {
      focusField(validation.firstInvalidField);
      return;
    }

    var payload = buildPayload();
    setLoadingState(true);

    sendToBackend(payload)
      .then(function (response) {
        setLoadingState(false);

        if (response && response.success === true) {
          showSuccessScreen(response.submissionId || "");
          return;
        }

        // Server-side validation or handled error
        if (response && response.fieldErrors && typeof response.fieldErrors === "object") {
          var firstServerField = null;
          var keys = Object.keys(response.fieldErrors);
          for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            setFieldError(k, response.fieldErrors[k]);
            if (!firstServerField) firstServerField = k;
          }
          if (firstServerField) {
            focusField(firstServerField);
          }
        }

        showSubmitError(
          "مقدرناش نحفظ تقييمك دلوقتي",
          (response && response.error) ||
            "إجاباتك لسه محفوظة زي ما هي — راجعها وحاول تبعتها تاني."
        );
      })
      .catch(function (error) {
        setLoadingState(false);
        var friendly = formatErrorForUser(error);
        showSubmitError(friendly.title, friendly.message);
      });
  });

  // Live updates for progress bar, character counters, and inline error clearing
  form.addEventListener("input", function (event) {
    var target = event.target;
    if (!target || !target.name) return;

    if (target.tagName === "TEXTAREA") {
      updateCharCounter(target);
    }

    if (target.name === "additionalComments") {
      if (target.value.length <= MAX_TEXT_LENGTH) {
        setFieldError("additionalComments", "");
      }
    } else if (isFieldFilled(target.name) && target.value.length <= MAX_TEXT_LENGTH) {
      setFieldError(target.name, "");
    }

    hideSubmitError();
    updateProgress();
  });

  form.addEventListener("change", function (event) {
    var target = event.target;
    if (!target || !target.name) return;

    if (isFieldFilled(target.name)) {
      setFieldError(target.name, "");
    }

    hideSubmitError();
    updateProgress();
  });

  if (newResponseBtn) {
    newResponseBtn.addEventListener("click", resetForNewResponse);
  }

  // Initialize on load
  var initialTextareas = form.querySelectorAll("textarea");
  for (var t = 0; t < initialTextareas.length; t++) {
    updateCharCounter(initialTextareas[t]);
  }
  updateProgress();
  loadCoursesFromBackend();
})();
