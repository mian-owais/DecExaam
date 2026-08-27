import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { COUNTRIES } from "../countries";
import {
  ID_TYPE_LABEL,
  idLabelForCountry,
  validateEmail,
  validateIdNumber,
  validateMobile,
  validatePassword,
  type IdType,
} from "../idFormat";
import { registerStudent } from "../studentApi";
import { useStudentAuth } from "../studentAuth";
import PasswordStrengthMeter from "../components/PasswordStrengthMeter";

// Deliberately minimal: only what DecExam itself actually uses, either
// on-chain (fullName + the ID number's hash, once a teacher registers this
// student for a specific test -- see rollNumber.ts/prepare-register.ts) or
// in the teacher's own request-review table (guardianName, countryResidence,
// email, mobile, institution -- see api/tests/[pda]/requests.ts's exact
// column list). Nothing here is collected just because a generic
// registration form might have it.
type FormState = {
  fullName: string;
  guardianName: string;
  countryResidence: string;
  idType: IdType;
  idNumber: string;
  email: string;
  mobile: string;
  institution: string;
  password: string;
  confirmPassword: string;
  acceptTerms: boolean;
};

const INITIAL: FormState = {
  fullName: "", guardianName: "", countryResidence: "", idType: "national_id", idNumber: "",
  email: "", mobile: "", institution: "", password: "", confirmPassword: "", acceptTerms: false,
};

const REQUIRED_LABELS: Record<string, string> = {
  fullName: "Full name", guardianName: "Father's/Mother's/Guardian's name",
  countryResidence: "Country of residence", institution: "Institution",
};

function validateField(field: keyof FormState, form: FormState): string | undefined {
  switch (field) {
    case "idNumber":
      return validateIdNumber(form.idType, form.idNumber).message;
    case "email":
      return validateEmail(form.email).message;
    case "mobile":
      return validateMobile(form.mobile).message;
    case "password":
      return validatePassword(form.password).message;
    case "confirmPassword":
      return form.confirmPassword !== form.password ? "Passwords don't match" : undefined;
    case "acceptTerms":
      return form.acceptTerms ? undefined : "You must accept the Terms and Privacy Policy";
    default: {
      if (REQUIRED_LABELS[field as string] && !String(form[field]).trim()) {
        return `${REQUIRED_LABELS[field as string]} is required`;
      }
      return undefined;
    }
  }
}

const ALL_FIELDS = Object.keys(INITIAL) as (keyof FormState)[];

export default function StudentRegister() {
  const navigate = useNavigate();
  const { refresh } = useStudentAuth();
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

  const handleSubmit = async () => {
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
      await registerStudent({
        fullName: form.fullName.trim(),
        guardianName: form.guardianName.trim(),
        countryResidence: form.countryResidence,
        idType: form.idType,
        idNumber: form.idNumber.trim(),
        email: form.email.trim(),
        mobile: form.mobile.trim(),
        institution: form.institution.trim(),
        password: form.password,
      });
      await refresh();
      navigate("/student/dashboard");
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const err = (field: keyof FormState) => (touched[field] ? errors[field] : undefined);
  const idTypeLabel = ID_TYPE_LABEL[form.idType];

  return (
    <section className="card" style={{ maxWidth: 760 }}>
      <h2>Create your student account</h2>
      <p className="hint">
        Register once to browse open tests and request to join -- your details are reused every time you request a
        test, so you won't re-enter them.
      </p>

      <div className="reg-form-section">
        <h3>Personal information</h3>
        <div className="reg-form-grid">
          <Field label="Full name" required error={err("fullName")}>
            <input value={form.fullName} onChange={(e) => setField("fullName", e.target.value)} onBlur={() => handleBlur("fullName")} />
          </Field>
          <Field label="Father's / Mother's / Guardian's name" required error={err("guardianName")}>
            <input value={form.guardianName} onChange={(e) => setField("guardianName", e.target.value)} onBlur={() => handleBlur("guardianName")} />
          </Field>
          <Field label="Country of residence" required error={err("countryResidence")}>
            <select value={form.countryResidence} onChange={(e) => setField("countryResidence", e.target.value)} onBlur={() => handleBlur("countryResidence")}>
              <option value="">Select...</option>
              {COUNTRIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Current institution / school / university" required error={err("institution")}>
            <input value={form.institution} onChange={(e) => setField("institution", e.target.value)} onBlur={() => handleBlur("institution")} />
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Identification</h3>
        <div className="reg-form-grid">
          <Field label="Identification type" required>
            <select value={form.idType} onChange={(e) => setField("idType", e.target.value as IdType)}>
              <option value="cnic">CNIC</option>
              <option value="passport">Passport</option>
              <option value="national_id">National ID</option>
              <option value="other">Other government-issued ID</option>
            </select>
          </Field>
          <Field label={`${idTypeLabel} number`} required error={err("idNumber")}>
            <input
              value={form.idNumber}
              onChange={(e) => setField("idNumber", e.target.value)}
              onBlur={() => handleBlur("idNumber")}
              placeholder={form.idType === "cnic" ? "42101-1234567-1" : idTypeLabel}
            />
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Contact information</h3>
        <div className="reg-form-grid">
          <Field label="Email address" required error={err("email")}>
            <input type="email" value={form.email} onChange={(e) => setField("email", e.target.value)} onBlur={() => handleBlur("email")} />
          </Field>
          <Field label="Mobile number" required error={err("mobile")}>
            <input value={form.mobile} onChange={(e) => setField("mobile", e.target.value)} onBlur={() => handleBlur("mobile")} />
          </Field>
        </div>
      </div>

      <div className="reg-form-section">
        <h3>Account security</h3>
        <div className="reg-form-grid">
          <Field label="Password" required error={err("password")}>
            <input type="password" value={form.password} onChange={(e) => setField("password", e.target.value)} onBlur={() => handleBlur("password")} />
          </Field>
          <Field label="Confirm password" required error={err("confirmPassword")}>
            <input type="password" value={form.confirmPassword} onChange={(e) => setField("confirmPassword", e.target.value)} onBlur={() => handleBlur("confirmPassword")} />
          </Field>
          <div className="reg-field span-2">
            <PasswordStrengthMeter password={form.password} />
          </div>
        </div>
        <label style={{ marginTop: 10 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={form.acceptTerms}
              onChange={(e) => setField("acceptTerms", e.target.checked)}
              onBlur={() => handleBlur("acceptTerms")}
            />
            I accept the Terms and Privacy Policy
          </span>
        </label>
        {err("acceptTerms") && <p className="reg-field-error">{err("acceptTerms")}</p>}
      </div>

      {submitError && <p className="hint error">{submitError}</p>}

      <div className="row wrap">
        <button onClick={handleSubmit} disabled={submitting}>
          {submitting ? "Creating account..." : "Create account"}
        </button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Already have a student account? <Link to="/student/login">Log in</Link>.
      </p>
    </section>
  );
}

function Field({
  label, required, error, hint, span2, children,
}: {
  label: string; required?: boolean; error?: string; hint?: string; span2?: boolean; children: React.ReactNode;
}) {
  return (
    <div className={`reg-field${span2 ? " span-2" : ""}`}>
      <label>
        {label}
        {required && <span className="required-mark">*</span>}
        {hint && <span className="hint"> ({hint})</span>}
      </label>
      {children}
      {error && <p className="reg-field-error">{error}</p>}
    </div>
  );
}
