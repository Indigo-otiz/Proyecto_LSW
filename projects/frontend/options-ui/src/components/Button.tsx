import React from 'react';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  isLoading?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  children,
  variant = 'primary',
  size = 'md',
  isLoading = false,
  disabled,
  className = '',
  ...props
}) => {
  const base = 'inline-flex items-center justify-center font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-ss-bg disabled:opacity-50 disabled:cursor-not-allowed rounded';

  const sizes = {
    sm: 'text-xs px-2.5 py-1.5 gap-1.5',
    md: 'text-sm px-4 py-2 gap-2',
    lg: 'text-base px-5 py-2.5 gap-2.5 font-semibold',
  };

  const variants = {
    primary: 'bg-ss-action text-ss-onAction font-semibold hover:bg-ss-action/90 focus:ring-ss-focus active:scale-[0.99]',
    secondary: 'bg-ss-panel text-ss-text hover:bg-ss-raised border border-ss-control focus:ring-ss-focus',
    outline: 'bg-transparent text-ss-brand border border-ss-brand/60 hover:bg-ss-brand/10 focus:ring-ss-focus',
    danger: 'bg-ss-error/10 text-ss-error border border-ss-error/40 hover:bg-ss-error/20 focus:ring-ss-focus',
    ghost: 'bg-transparent text-ss-muted hover:text-ss-text hover:bg-ss-raised/50',
  };

  return (
    <button
      disabled={disabled || isLoading}
      className={`${base} ${sizes[size]} ${variants[variant]} ${className}`}
      {...props}
    >
      {isLoading ? (
        <span className="inline-block animate-spin mr-2 h-4 w-4 border-2 border-current border-t-transparent rounded-full" />
      ) : null}
      {children}
    </button>
  );
};
