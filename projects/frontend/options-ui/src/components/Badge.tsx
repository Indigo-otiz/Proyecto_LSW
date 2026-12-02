import React from 'react';

export interface BadgeProps {
  children: React.ReactNode;
  variant?: 'brand' | 'call' | 'put' | 'warning' | 'error' | 'neutral' | 'outline' | 'gain';
  size?: 'sm' | 'md';
  className?: string;
}

export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'neutral',
  size = 'md',
  className = '',
}) => {
  const sizes = {
    sm: 'text-[10px] px-1.5 py-0.5 tracking-wider',
    md: 'text-xs px-2.5 py-0.5 font-medium tracking-normal',
  };

  const variants = {
    brand: 'bg-ss-brand/15 text-ss-brand border border-ss-brand/30',
    call: 'bg-ss-call/15 text-ss-call border border-ss-call/30',
    put: 'bg-ss-put/15 text-ss-put border border-ss-put/30',
    warning: 'bg-ss-warning/15 text-ss-warning border border-ss-warning/30',
    error: 'bg-ss-error/15 text-ss-error border border-ss-error/30',
    gain: 'bg-ss-gain/15 text-ss-gain border border-ss-gain/30',
    neutral: 'bg-ss-raised text-ss-muted border border-ss-border',
    outline: 'border border-ss-border text-ss-subtle',
  };

  return (
    <span
      className={`inline-flex items-center justify-center tabular-nums uppercase rounded ${sizes[size]} ${variants[variant]} ${className}`}
    >
      {children}
    </span>
  );
};
