import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../evm/wallet";
import { isLocalDev } from "../localDev";
import { COUNTRIES } from "../countries";
import {
  ID_TYPE_LABEL,
  idLabelForCountry,
  validateEmail,
  validateIdNumber,
  validateMobile,
  type IdType,
} from "../idFormat";
import { registerCreator } from "../creatorApi";
import { useCreatorAuth } from "../creatorAuth";
import { useEnsureTeacherSession } from "../teacherAuth";
import { uploadBrandLogo, brandLogoUrl, MAX_LOGO_BYTES } from "../brandLogo";
import { describeError } from "../errors";

// Mirrors StudentRegister.tsx's FormState/field set exactly, minus
// password/confirmPassword/acceptTerms -- a creator has no separate
// credential to set, its identity is the wallet itself (proven via
// requireTeacherWallet before this can ever submit).
type FormState = {
  fullName: string;
  guardianName: string;
  countryResidence: string;
  idType: IdType;
  idNumber: string;
  email: string;
  mobile: string;
  institution: string;
  // Optional, unlike every field above it -- see validateField's default
  // case, which only enforces REQUIRED_LABELS. brandLogoUri is
  // deliberately NOT here: validateField does `String(form[field]).trim()`
  // against every key of FormState, and a null/undefined uri would stringify
  // to the literal "null"/"undefined" rather than an empty string. It gets
  // its own useState below instead, mirroring BlogPostForm.tsx's
  // featuredImageUri precedent.
  brandName: string;
};

const INITIAL: FormState = {
  fullName: "", guardianName: "", countryResidence: "", idType: "national_id", idNumber: "",
  email: "", mobile: "", institution: "", brandName: "",
};

const REQUIRED_LABELS: Record<string, string> = {
  fullName: "Full name", guardianName: "Father's/Mother's/Guardian's name",
  countryResidence: "Country of residence", institution: "Institution / organization",
};

// Mirrors api/auth/[action].ts's MAX_BRAND_NAME_LENGTH -- kept as a
// separate constant rather than imported, since api/ handlers aren't
// importable from a client bundle.
const MAX_BRAND_NAME_LENGTH = 64;

function validateField(field: keyof FormState, form: FormState): string | undefined {
  switch (field) {
    case "idNumber":
      return validateIdNumber(form.idType, form.idNumber).message;
    case "email":
      return validateEmail(form.email).message;
    case "mobile":
      return validateMobile(form.mobile).message;
    case "brandName":
      // Not in REQUIRED_LABELS -- optional, so only a length ceiling applies.
      return form.brandName.trim().length > MAX_BRAND_NAME_LENGTH
        ? `Brand name must be ${MAX_BRAND_NAME_LENGTH} characters or fewer`
        : undefined;
    default: {
      if (REQUIRED_LABELS[field as string] && !String(form[field]).trim()) {
        return `${REQUIRED_LABELS[field as string]} is required`;
      }
      return undefined;
    }
  }
}

const ALL_FIELDS = Object.keys(INITIAL) as (keyof FormState)[];

/**
 * Registration for a test-creator wallet -- Admin approval is required
 * afterward before /create becomes reachable (see RequireApprovedCreator
 * in App.tsx). Reusing StudentRegister.tsx's field set was a deliberate
 * choice (not a default): same KYC shape, same crypto/dedup guarantees
 * in api/_crypto.ts, just no password.
 */
export default function CreatorRegister() {
  const navigate = useNavigate();
  const { address } = useWallet();
  const { checkStatus } = useCreatorAuth();
  const ensureTeacherSession = useEnsureTeacherSession();
  const [form, setForm] = useState<FormState>(INITIAL);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof FormState, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Kept out of FormState -- see the doc comment on FormState.brandName
  // above. Uploaded on file-select (not deferred to submit), same
  // BlogPostForm.tsx precedent, so a slow upload doesn't stall the rest of
  // the form and the creator sees both preview chips before submitting.
  const [brandLogoUri, setBrandLogoUri] = useState<string | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  const setField = <K extends keyof FormState>(field: K, value: FormState[K]) => {
    const next = { ...form, [field]: value };
    if (field === "countryResidence" && typeof value === "string") {
      next.idType = idLabelForCountry(value);
    }
    setForm(next);
    if (touched[field]) setErrors((prev) => ({ ...prev, [field]: validateField(field, next) }));
  };

  const handleBlur = (field: keyof FormState) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors((prev) => ({ ...prev, [field]: validateField(field, form) }));
  };

  const handleLogoChange = async (file: File | null) => {
    if (!file) return;
    setLogoUploading(true);
    setLogoError(null);
    try {
      // Establishes the teacher-wallet session if it isn't already --
      // sessionStorage-cached (see teacherAuth.ts), so this only ever
      // prompts a wallet signature once per hour, not once per field.
      // Without this, a creator deep-linking straight to this page (never
      // having visited /login/creator, the only other place that
      // currently calls it) would hit a 401 on the upload with no wallet
      // prompt to recover from.
      await ensureTeacherSession();
      const { uri } = await uploadBrandLogo(file);
      setBrandLogoUri(uri);
    } catch (err) {
      setLogoError(describeError(err));
    } finally {
      setLogoUploading(false);
    }
  };

  const removeLogo = () => {
    setBrandLogoUri(null);
    setLogoError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!address) {
      setSubmitError("connect a wallet first");
      return;
    }
    const nextErrors: Partial<Record<keyof FormState, string>> = {};
    for (const field of ALL_FIELDS) {
      const msg = validateField(field, form);
      if (msg) nextErrors[field] = msg;
    }
    setErrors(nextErrors);
    setTouched(Object.fromEntries(ALL_FIELDS.map((f) => [f, true])) as Partial<Record<keyof FormState, boolean>>);
    if (Object.keys(nextErrors).length > 0) return;

    // Local development has no /api backend to register with, and needs
    // none: localDev.ts already treats the connected wallet as an approved
    // creator. Compiled out of every production build.
    if (isLocalDev) {
      await checkStatus().catch(() => {});
      navigate("/login/creator");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      await registerCreator({
        fullName: form.fullName.trim(),
        guardianName: form.guardianName.trim(),
        countryResidence: form.countryResidence,
        idType: form.idType,
        idNumber: form.idNumber.trim(),
        email: form.email.trim(),
        mobile: form.mobile.trim(),
        institution: form.institution.trim(),
        brandName: form.brandName.trim() || undefined,
        brandLogoUri: brandLogoUri ?? undefined,
      });
      // checkStatus() re-establishes the teacher session anyway (already
      // cached from submitting above) and refreshes the shared status so
      // CreatorLogin.tsx reflects "pending" immediately on arrival,
      // rather than the stale "none" it last saw.
      await checkStatus().catch(() => {});
      navigate("/login/creator");
    } catch (err) {
      setSubmitError(describeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const err = (field: keyof FormState) => (touched[field] ? errors[field] : undefined);
  const idTypeLabel = ID_TYPE_LABEL[form.idType];

  return (
    <section className="card" style={{ maxWidth: 760 }}>
      <h2>Register as a test creator</h2>
      <p className="hint">
        An Admin reviews every request before it's approved. Once approved, this wallet can create tests -- you can
        still open pages for tests you've already created while a request is pending.
      </p>

      <form onSubmit={handleSubmit} noValidate>
      <div className="reg-form-section">
        <h3>Personal information</h3>
        <div className="reg-form-grid">
          <Field name="fullName" label="Full name" required error={err("fullName")}>
            {(a) => (
              <input {...a} autoComplete="name" value={form.fullName} onChange={(e) => setField("fullName", e.target.value)} onBlur={() => handleBlur("fullName")} />
            )}
          </Field>
          <Field name="guardianName" label="Father's / Mother's / Guardian's name" required error={err("guardianName")}>
            {(a) => (
              <input {...a} value={form.guardianName} onChange={(e) => setField("guardianName", e.target.value)} onBlur={() => handleBlur("guardianName")} />
            )}
          </Field>
          <Field name="countryResidence" label="Country of residence" required error={err("countryResidence")}>
            {(a) => (
              <select {...a} autoComplete="country-name" value={form.countryResidence} onChange={(e) => setField("countryResidence", e.target.value)} onBlur={() => handleBlur("countryResidence")}>
                <option value="">Select...</option>
                {COUNTRIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            )}
          </Field>
          <Field name="institution" label="Institution / organization" required error={err("institution")}>
            {(a) => (
              <input {...a} autoComplete="organization" value={form.institution} onChange={(e) => setField("institution", e.target.value)} onBlur={() => handleBlur("institution")} />
            )}
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Identification</h3>
        <div className="reg-form-grid">
          <Field name="idType" label="Identification type" required>
            {(a) => (
              <select {...a} value={form.idType} onChange={(e) => setField("idType", e.target.value as IdType)}>
                <option value="cnic">CNIC</option>
                <option value="passport">Passport</option>
                <option value="national_id">National ID</option>
                <option value="other">Other government-issued ID</option>
              </select>
            )}
          </Field>
          <Field name="idNumber" label={`${idTypeLabel} number`} required error={err("idNumber")}>
            {(a) => (
              <input
                {...a}
                value={form.idNumber}
                onChange={(e) => setField("idNumber", e.target.value)}
                onBlur={() => handleBlur("idNumber")}
                placeholder={form.idType === "cnic" ? "42101-1234567-1" : idTypeLabel}
              />
            )}
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Contact information</h3>
        <div className="reg-form-grid">
          <Field name="email" label="Email address" required error={err("email")}>
            {(a) => (
              <input {...a} type="email" autoComplete="email" value={form.email} onChange={(e) => setField("email", e.target.value)} onBlur={() => handleBlur("email")} />
            )}
          </Field>
          <Field name="mobile" label="Mobile number" error={err("mobile")}>
            {(a) => (
              <input {...a} type="tel" autoComplete="tel" value={form.mobile} onChange={(e) => setField("mobile", e.target.value)} onBlur={() => handleBlur("mobile")} />
            )}
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Branding (optional)</h3>
        <p className="hint">
          Shown on class result sheets and student certificates for every test this wallet creates. Leave blank to
          use DecExam's own branding.
        </p>
        <div className="reg-form-grid">
          <Field name="brandName" label="Brand / company name" error={err("brandName")}>
            {(a) => (
              <input
                {...a}
                maxLength={64}
                value={form.brandName}
                onChange={(e) => setField("brandName", e.target.value)}
                onBlur={() => handleBlur("brandName")}
              />
            )}
          </Field>
          <div className="reg-field">
            <label htmlFor="creator-reg-brandLogo">Logo</label>
            <input
              id="creator-reg-brandLogo"
              type="file"
              className="file-input"
              accept="image/png,image/jpeg,image/webp"
              disabled={logoUploading}
              onChange={(e) => handleLogoChange(e.target.files?.[0] ?? null)}
            />
            {logoUploading && <p className="hint">Uploading…</p>}
            {logoError && (
              <p className="reg-field-error" role="alert">
                {logoError}
              </p>
            )}
            {brandLogoUri && (
              <>
                {/* Your logo appears on a dark certificate and on a white printed
                    result sheet -- both previews below are what it will actually
                    look like on each, not a single generic swatch. A logo that's
                    dark-on-transparent can vanish on the certificate; one that's
                    white-on-transparent can vanish on the result sheet. */}
                <p className="hint">Your logo appears on a dark certificate and a white printed sheet -- check both:</p>
                <div className="brand-logo-previews">
                  {/* One preview, not two. This used to show the logo on
                      black as well, because the certificate was drawn on a
                      near-black canvas. The certificate is now a light
                      document and sets the logo on a white chip, so white
                      is the only background it actually renders against. */}
                  <div className="brand-logo-preview-chip brand-logo-preview-chip--light">
                    <img src={brandLogoUrl(brandLogoUri) ?? undefined} alt="" />
                    <span className="brand-logo-preview-caption">On certificates and result sheets</span>
                  </div>
                </div>
                <button type="button" className="btn-danger-ghost" onClick={removeLogo}>
                  Remove logo
                </button>
              </>
            )}
            <p className="hint">PNG, JPEG, or WebP, up to {Math.round(MAX_LOGO_BYTES / (1024 * 1024))}MB.</p>
          </div>
        </div>
      </div>

      {!address && <p className="hint error">Connect a wallet before submitting -- see the top bar.</p>}
      {submitError && (
        <p className="hint error" role="alert">
          {submitError}
        </p>
      )}

      <div className="row wrap">
        <button type="submit" disabled={submitting || !address}>
          {submitting ? "Submitting..." : "Submit for approval"}
        </button>
      </div>
      </form>
    </section>
  );
}

/** Same a11y-labelled-field pattern as StudentRegister.tsx's own Field -- duplicated rather than extracted, since it's the only other consumer. */
function Field({
  name, label, required, error, children,
}: {
  name: string;
  label: string;
  required?: boolean;
  error?: string;
  children: (a11y: {
    id: string;
    "aria-invalid": boolean | undefined;
    "aria-describedby": string | undefined;
  }) => React.ReactNode;
}) {
  const id = `creator-reg-${name}`;
  const errorId = `${id}-error`;
  return (
    <div className="reg-field">
      <label htmlFor={id}>
        {label}
        {required && <span className="required-mark">*</span>}
      </label>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": error ? errorId : undefined,
      })}
      {error && (
        <p className="reg-field-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
