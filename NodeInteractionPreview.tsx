import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  getNodeMode,
  NodeCategory,
  NODE_MODE_REGISTRY,
} from './nodeInteractionRegistry';

export function NodeInteractionPreview() {
  const [category, setCategory] = useState<NodeCategory>('basketball_court');
  const mode = getNodeMode(category);

  return (
    <View style={styles.panel}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.eyebrow}>FEATURE-FLAGGED · READ-ONLY PREVIEW</Text>
        <Text style={styles.title}>City interaction modes</Text>
        <Text style={styles.identity}>{mode.identity}</Text>
        <Text style={styles.notice}>
          Preview only. These controls do not create sessions, observations,
          events, or XP.
        </Text>

        <View style={styles.categories}>
          {NODE_MODE_REGISTRY.map((item) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: item.category === category }}
              key={item.category}
              onPress={() => setCategory(item.category)}
              style={[
                styles.category,
                item.category === category && styles.selectedCategory,
              ]}
            >
              <Text
                style={[
                  styles.categoryText,
                  item.category === category && styles.selectedCategoryText,
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {mode.interactions.map((interaction) => (
          <View key={interaction.id} style={styles.interaction}>
            <View style={styles.interactionHeader}>
              <Text style={styles.step}>{interaction.step}</Text>
              <Text style={styles.eligibility}>{interaction.eligibility}</Text>
            </View>
            <Text style={styles.interactionTitle}>{interaction.label}</Text>
            <Text style={styles.description}>{interaction.description}</Text>
            <Text style={styles.evidence}>Evidence: {interaction.evidence}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    left: 18,
    right: 18,
    bottom: 40,
    maxHeight: '68%',
    backgroundColor: 'rgba(15,15,19,0.96)',
    borderRadius: 20,
    padding: 16,
  },
  content: {
    paddingBottom: 4,
  },
  eyebrow: {
    color: '#B79CFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  title: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '800',
    marginTop: 6,
  },
  identity: {
    color: '#d7d7dc',
    fontSize: 12,
    marginTop: 3,
  },
  notice: {
    color: '#aaaaaf',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
    marginBottom: 12,
  },
  categories: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    marginBottom: 12,
  },
  category: {
    borderColor: '#494953',
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  selectedCategory: {
    backgroundColor: '#ffffff',
    borderColor: '#ffffff',
  },
  categoryText: {
    color: '#d7d7dc',
    fontSize: 11,
    fontWeight: '700',
  },
  selectedCategoryText: {
    color: '#16161D',
  },
  interaction: {
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 12,
    padding: 11,
    marginBottom: 8,
  },
  interactionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  step: {
    color: '#7DFF89',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
  },
  eligibility: {
    color: '#B79CFF',
    fontSize: 9,
    fontWeight: '700',
  },
  interactionTitle: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
    marginTop: 5,
  },
  description: {
    color: '#d7d7dc',
    fontSize: 12,
    lineHeight: 16,
    marginTop: 4,
  },
  evidence: {
    color: '#aaaaaf',
    fontSize: 11,
    lineHeight: 15,
    marginTop: 5,
  },
});
