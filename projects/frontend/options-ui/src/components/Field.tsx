import React from 'react';

export interface FieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
  prefix?: string;
  suffix?: string;
}

export const Field: React.FC<FieldProps> = ({
  label,
  error,
  hint,
  prefix,
  suffix,
  id,
  className = '',
  disabled,
  ...props
}) => {
  const inputId = id || label.toLowerCase().replace(/\s+/g, '-');

  return (
    <div className="flex flex-col gap-1.5 w-full">
      <div className="flex justify-between items-center text-xs">
        <label htmlFor={inputId} className="font-medium text-ss-muted">
          {label}
        </label>
        {hint ? <span className="text-ss-subtle">{hint}</span> : null}
      </div>

      <div className="relative flex items-center rounded border border-ss-border bg-ss-raised/60 focus-within:border-ss-brand focus-within:ring-1 focus-within:ring-ss-brand transition-colors">
        {prefix ? (
          <span className="pl-3 pr-1 text-sm text-ss-subtle select-none">{prefix}</span>
        ) : null}

        <input
          id={inputId}
          disabled={disabled}
          className={`w-full bg-transparent px-3 py-2 text-sm text-ss-text placeholder:text-ss-subtle/50 focus:outline-none disabled:opacity-50 ${prefix ? 'pl-1' : ''} ${suffix ? 'pr-1' : ''} ${className}`}
          {...props}
        />

        {suffix ? (
          <span className="pr-3 pl-1 text-xs tabular-nums text-ss-subtle select-none">{suffix}</span>
        ) : null}
      </div>

      {error ? (
        <span className="text-xs text-ss-error mt-0.5">{error}</span>
      ) : null}
    </div>
  );
};
