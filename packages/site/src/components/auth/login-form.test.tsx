import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { LoginForm, PasswordlessCodeForm } from "~/components/auth/login-form";

describe("sign-in form", () => {
  test("keeps the password fields when the email sign-in is off", () => {
    const html = renderToStaticMarkup(<LoginForm />);

    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    expect(html).not.toContain("Email a sign-in link");
    expect(html).not.toContain('name="code"');
    expect(html).toContain("Join the waitlist");
    expect(html).not.toContain("Create an account");
  });

  test("shows the email sign-in and keeps the password form", () => {
    const html = renderToStaticMarkup(<LoginForm passwordless />);

    expect(html).toContain('name="password"');
    expect(html).toContain("Email a sign-in link");
    expect(html).toContain("Or receive a sign-in link and a code by email.");
  });

  test("asks for the code after the email is sent", () => {
    const html = renderToStaticMarkup(<PasswordlessCodeForm email="ada@example.com" />);

    expect(html).toContain('name="code"');
    expect(html).toContain("Open the link, or enter the code.");
    expect(html).toContain("Sign in with the code");
    expect(html).toContain("one-time-code");
  });
});
