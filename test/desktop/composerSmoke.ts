type DesktopEvaluator = { evaluate<T>(expression: string): Promise<T> };

/** Check the responsive composer in the production renderer. */
export async function smokeComposer(desktop: DesktopEvaluator) {
  const result = await desktop.evaluate<{ width: number; overflow: boolean }[]>(`(() => {
    const composer = document.querySelector('.mc-chatflow .mc-composer');
    if (!composer) throw new Error('Composer not found');
    const previous = composer.getAttribute('style');
    try {
      return [340, 440, 540, 640, 800].map(width => {
        composer.style.width = width + 'px';
        const bounds = composer.getBoundingClientRect();
        const controls = [...composer.querySelectorAll('.mc-composer__bar button')]
          .filter(button => button.getBoundingClientRect().width > 0);
        return { width, overflow: controls.some(button => {
          const rect = button.getBoundingClientRect();
          return rect.left < bounds.left - 1 || rect.right > bounds.right + 1;
        }) };
      });
    } finally {
      if (previous === null) composer.removeAttribute('style');
      else composer.setAttribute('style', previous);
    }
  })()`);
  if (result.some(item => item.overflow)) throw new Error(`Composer controls overflow: ${JSON.stringify(result)}`);
  console.log("Electron responsive composer controls remain within the input frame.");
}
