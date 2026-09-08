import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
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
};

const INITIAL: FormState = {
  fullName: "", guardianName: "", countryResidence: "", idType: "national_id", idNumber: "",
  email: "", mobile: "", institution: "",
};

const REQUIRED_LABELS: Record<string, string> = {
  fullName: "Full name", guardianName: "Father's/Mother's/Guardian's name",
  countryResidence: "Country of residence", institution: "Institution / organization",
};

function validateField(field: keyof FormState, form: FormState): string | undefined {
  switch (field) {
    case "idNumber":
      return validateIdNumber(form.idType, form.idNumber).message;
    case "email":
      return validateEmail(form.email).message;
    case "mobile":
      return validateMobile(form.mobile).message;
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
  const { publicKey } = useWallet();
  const { checkStatus } = useCreatorAuth();
  const [form, setForm] = useState<FormState>(INITIAL);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof FormState, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publicKey) {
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

      {!publicKey && <p className="hint error">Connect a wallet before submitting -- see the top bar.</p>}
      {submitError && (
        <p className="hint error" role="alert">
          {submitError}
        </p>
      )}

      <div className="row wrap">
        <button type="submit" disabled={submitting || !publicKey}>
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
