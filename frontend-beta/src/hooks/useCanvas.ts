import { useRef, useEffect } from 'react';

/**
 * Custom hook for high-performance canvas rendering
 * Handles resize, pixel ratio, and automatic redraws
 */
export function useCanvas<T>(
  drawFunction: (canvas: HTMLCanvasElement, data: T) => void,
  data: T | null,
  dependencies: any[] = []
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;

    // Cancel any pending animation frame
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }

    // Use requestAnimationFrame for smooth rendering
    animationFrameRef.current = requestAnimationFrame(() => {
      drawFunction(canvas, data);
    });

    // Handle window resize
    const handleResize = () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
      animationFrameRef.current = requestAnimationFrame(() => {
        drawFunction(canvas, data);
      });
    };

    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [data, ...dependencies]);

  return canvasRef;
}
