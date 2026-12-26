interface StartupFeedback {
  ready(): void;
  delayed(): void;
  failed(error: unknown): void;
}

/** Watch only initial interface loading. A delayed indicator never aborts a
 * legitimate import and must never reload an in-flight plugin file operation. */
export async function startRenderer(
  load: () => Promise<unknown>,
  feedback: StartupFeedback,
): Promise<void> {
  const timer = setTimeout(() => feedback.delayed(), 15000);
  try {
    await load();
    feedback.ready();
  } catch (error) {
    feedback.failed(error);
  } finally {
    clearTimeout(timer);
  }
}
