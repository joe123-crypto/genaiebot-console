// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/image', () => ({ default: (props: Record<string, unknown>) => createElement('img', { alt: props.alt, src: props.src }) }));
vi.mock('@/app/onboarding/actions', () => ({ skipOnboardingCampaignAction: vi.fn() }));

import { OnboardingLayout } from '@/app/onboarding/_components/onboarding-frame';
import type { OnboardingStep } from '@/src/domains/onboarding';

/** The wizard is a screen of its own: no console around it, and where it stands. */

const operator = { uid: 'u1', name: 'Ada Lovelace', email: 'ada@example.com' };
const frame = (step: OnboardingStep, width?: 'narrow' | 'wide') => render(createElement(OnboardingLayout, {
  operator, step, title: 'A step', subtitle: 'What it is for.', width,
  children: createElement('section', { className: 'card' }, 'Step content'),
}));

afterEach(cleanup);

describe('OnboardingLayout', () => {
  it('omits bot creation from an invited member’s progress', () => {
    render(createElement(OnboardingLayout, { operator, step: 'whatsapp', steps: ['whatsapp', 'campaign'], children: 'Link your phone' }));
    expect(screen.queryByText('Create your bot')).toBeNull();
    expect(screen.getByText('Step 2 of 3 · Connect a channel')).toBeTruthy();
  });
  it('leaves the console out: no sidebar and no section links', () => {
    const { container } = frame('whatsapp');
    expect(container.querySelector('.console-sidebar')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Console sections' })).toBeNull();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it.each([
    ['bot', 1, 'Create your bot'],
    ['whatsapp', 2, 'Connect a channel'],
    ['campaign', 3, 'Create a campaign'],
  ] as const)('marks %s as the step in hand, with every step before it done', (step, at, label) => {
    frame(step);
    const stages = within(screen.getByRole('navigation', { name: 'Setup progress' })).getAllByRole('listitem');
    expect(stages).toHaveLength(4);
    stages.forEach((stage, index) => {
      expect(stage.classList.contains(index < at ? 'is-done' : index === at ? 'is-current' : 'is-upcoming')).toBe(true);
      expect(stage.getAttribute('aria-current')).toBe(index === at ? 'step' : null);
    });
    expect(stages[at].textContent).toContain(label);
    expect(screen.getByText(`Step ${at + 1} of 4 · ${label}`)).toBeTruthy();
  });

  it('centres the step under its heading at the width it asks for', () => {
    const { container } = frame('campaign', 'wide');
    expect(screen.getByRole('heading', { level: 1, name: 'A step' })).toBeTruthy();
    expect(container.querySelector('.onboarding-main.is-wide')?.textContent).toBe('Step content');
    cleanup();
    expect(frame('bot').container.querySelector('.onboarding-main.is-narrow')).not.toBeNull();
  });

  it.each(['bot', 'whatsapp'] as const)('requires the %s step while keeping sign-out available', (step) => {
    const { container } = frame(step);
    expect(screen.queryByRole('button', { name: 'Skip setup' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More about Skipping setup' })).toBeNull();
    expect(screen.queryByText('You can finish setup later from the console.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(container.querySelector('.onboarding-sign-out')).not.toBeNull();
    expect(screen.getByText(/Signed in as Ada Lovelace, ada@example.com/)).toBeTruthy();
  });

  it.each([true, false])('offers campaign skipping below the form, with a frame heading: %s', (withHeading) => {
    const { container } = render(createElement(OnboardingLayout, {
      operator, step: 'campaign', width: 'wide', title: withHeading ? 'Create your first campaign' : undefined,
      children: createElement('form', null, withHeading ? 'Campaign details' : 'Captions'),
    }));
    const button = screen.getByRole('button', { name: 'Skip setup' });
    expect(button.getAttribute('type')).toBe('submit');
    expect(button.closest('form')?.parentElement).toBe(container.querySelector('.onboarding-body'));
    expect(container.querySelector('.onboarding-main')?.nextElementSibling).toBe(button.closest('form'));
    expect(screen.getByText('You can create a campaign later from the console.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});
