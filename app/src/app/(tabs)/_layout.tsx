import React from 'react';
import { Tabs } from 'expo-router/js-tabs';
import { TabBar } from '../../components/TabBar';
import { colors } from '../../lib/theme';

export default function TabsLayout() {
  return (
    <Tabs tabBar={(props) => <TabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg } }}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="meetings" />
      <Tabs.Screen name="new" />
      <Tabs.Screen name="actions" />
      <Tabs.Screen name="me" />
    </Tabs>
  );
}
