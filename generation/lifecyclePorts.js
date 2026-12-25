import { loadOptionalRuntimeWithDeadline } from '../utils/optionalModuleLoader.js';

let refreshDataViewRef;

let asyncRuntimeFeatureRef = null;

let imageRuntimeFeatureRef = null;

export function configureLifecyclePorts({ refreshDataView: refreshDataViewCallback, asyncRuntimeFeature, imageRuntimeFeature }) {
    refreshDataViewRef = refreshDataViewCallback;
    asyncRuntimeFeatureRef = asyncRuntimeFeature;
    imageRuntimeFeatureRef = imageRuntimeFeature;
}

export function refreshDataView() {
    refreshDataViewRef();
}

function useFeature(feature) {
    return loadOptionalRuntimeWithDeadline(() => feature.use());
}

export function loadAsyncRuntime() {
    return useFeature(asyncRuntimeFeatureRef);
}

export function getReadyAsyncRuntime() {
    // The async feature has no activation hook: a loaded module is already
    // usable. (The image feature is different and correctly checks initialized.)
    return asyncRuntimeFeatureRef.isLoaded()
        ? asyncRuntimeFeatureRef.peek() || null
        : null;
}

export function getReadyImageRuntime() {
    return imageRuntimeFeatureRef.isInitialized()
        ? imageRuntimeFeatureRef.peek() || null
        : null;
}

export function cancelLoadedAsyncRuns() {
    // Before startup finishes no runtime can be loaded, so there is nothing to cancel.
    asyncRuntimeFeatureRef?.peek()?.cancelAsyncPostProcessingRuns();
}

export function hasImageRuntimeFeature() {
    return Boolean(imageRuntimeFeatureRef);
}

export function loadImageRuntimeFeature() {
    return useFeature(imageRuntimeFeatureRef);
}
