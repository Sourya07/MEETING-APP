// Placeholder route for the centre "Record" tab – the tab bar opens /record as a full-screen modal instead.
import { Redirect } from 'expo-router';

export default function NewRecording() {
  return <Redirect href="/record" />;
}
