'use client';

import { useEffect, useRef } from 'react';

import { UserEventRecorder } from '@dajava/sdk/eventRecorder';

const DajavaSdkLayer = () => {
  const recorderRef = useRef<UserEventRecorder | null>(null);

  useEffect(() => {
    const projectId = process.env.NEXT_PUBLIC_DAJAVA_PROJECT_ID;
    const endpoint = process.env.NEXT_PUBLIC_DAJAVA_BEHAVIOR_ENDPOINT;
    if (!projectId || !endpoint || recorderRef.current) {
      return;
    }

    recorderRef.current = new UserEventRecorder({ projectId, endpoint, environment: process.env.NODE_ENV });
    recorderRef.current.startRecording();

    return () => {
      if (recorderRef.current) {
        recorderRef.current.stopRecording();
        recorderRef.current = null;
      }
    };
  }, []);
  return null;
};

DajavaSdkLayer.displayName = 'DajavaSdkLayer';

export default DajavaSdkLayer;
