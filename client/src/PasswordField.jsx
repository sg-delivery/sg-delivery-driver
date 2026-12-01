import { useState } from 'react'

// Password input with a Show/Hide button inside the field.
// Passwords are hidden by default. Used on every password field:
// login, sign-up, reset, delete-account confirmation.

export default function PasswordField({
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled = false,
}) {
  const [show, setShow] = useState(false)
  return (
    <div>
      {label && <label className="block text-xs font-semibold text-gray-500 mb-1">{label}</label>}
      <div className="relative">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          disabled={disabled}
          className="w-full rounded-lg border border-gray-300 px-3 py-2.5 pr-16 text-base outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:bg-gray-100"
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setShow((s) => !s)}
          disabled={disabled}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-semibold text-brand-600 px-1 py-1 disabled:text-gray-400"
        >
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
    </div>
  )
}
