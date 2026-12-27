export interface Progress {
    status: string;
    completed: number;
    total: number;
}

export function trackBytes(onProgress: (completed: number) => void, onChunk?: (chunk: Uint8Array) => void) {
    let completed = 0;
    onProgress(completed);

    return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            onChunk?.(chunk);
            completed += chunk.length;
            onProgress(completed);
            controller.enqueue(chunk);
        }
    });
}
